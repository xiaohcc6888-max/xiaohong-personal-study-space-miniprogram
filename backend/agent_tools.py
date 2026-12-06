"""受控学习智能体工具层：严格绑定当前登录用户 ID，仅开放白名单增量/状态修改/客户端准备工具，并写入 AgentDecision 审计日志。"""

import base64
import json
import re

MAX_ACTIONS_PER_TURN = 6
ALLOWED_TOOLS = (
    "create_plan",
    "add_plan_task",
    "update_plan_task",
    "toggle_plan_task",
    "add_todo",
    "update_todo",
    "toggle_todo",
    "add_course",
    "prepare_focus",
    "read_document",
)
WEEKDAY_CN = ("一", "二", "三", "四", "五", "六", "日")
PLACEHOLDER_COURSE_RE = re.compile(r"周数|校区|场地|教师|教学班|学班")
PERIOD_ONLY_RE = re.compile(r"第\s*\d*\s*(?:[-—至]\s*\d*\s*)?节?")
TIME_HHMM_RE = re.compile(r"^\d{2}:\d{2}$")

FAKE_WRITE_CLAIM_RE = re.compile(
    r"已(?:帮你|为你|经)?(?:成功)?(?:写进|写入|加入|添加|创建|建立|新建|勾选|标记|修改|更新|调整好|准备好|设好|设置好)"
    r"|(?:加|写|建|改|设)好了"
    r"|写进「"
    r"|重新帮你(?:写|加|建|改)"
    r"|已加入计划"
    r"|已新建计划"
    r"|已添加待办"
    r"|已完成待办"
)
NEGATED_CLAIM_RE = re.compile(
    r"(?:未|没|没有|尚未|未能|无法|不能|无权|禁止|暂不支持)(?:成功)?(?:为你|帮你)?(?:写进|写入|加入|添加|创建|建立|新建|勾选|标记|修改|更新|删除)"
)
REFUSAL_GUARD_RE = re.compile(r"(?:没有|无权|无法|不能)[^。\n]{0,12}(?:删除|清空)|手动删除")
EXPLICIT_WRITE_INTENT_RE = re.compile(
    r"(?:给我|帮我|请)?(?:新建|建立|创建)(?:一个|个)?(?:全新)?[^。\n]{0,20}计划"
    r"|写进(?:去|计划)"
    r"|(?:帮我|给我|请)?(?:加|添加|记|改|修改)(?:一条|一个|个)?待办"
    r"|(?:帮我|给我|请)?(?:勾选|标为完成|取消勾选)"
    r"|(?:帮我|给我|请)?(?:修改|更新|改一下)[^。\n]{0,20}任务"
    r"|(?:帮我|给我|请)?(?:加|添加)(?:一门|个)?课"
    r"|(?:帮我|给我|请)?(?:准备|设置|设定|安排|开)(?:一个|个)?\s*\d+\s*(?:分钟|小时)[^。\n]{0,12}(?:专注|计时|番茄)"
    r"|重新(?:帮我)?(?:写|加|建)进去"
)

TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "create_plan",
            "description": "为用户创建一个全新的学习计划（包含目标、说明、指导和简洁拆解的每周/每日任务列表）。当用户要求新建/创建独立计划时优先调用此工具，不要误写入其他旧计划。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "新学习计划名称，简洁明了（1-120字），如：英语六级真题冲刺"},
                    "goal": {"type": "string", "description": "学习目标说明（1-500字）"},
                    "description": {"type": "string", "description": "可选，计划说明或时间安排原则"},
                    "guidance": {"type": "string", "description": "可选，学习方法与复盘指导"},
                    "tasks": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "拆解后的可执行任务列表（建议 3-10 条）。每条只含一个具体动作（15-45字），带排期前缀如：第1周 周五（19:00-20:00）：完成一套六级真题听力与对答案",
                    },
                },
                "required": ["name", "goal"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "add_plan_task",
            "description": "向当前用户已有的学习计划（## 任务安排）追加一条或多条学习任务并同步到任务清单。多个独立时段任务请拆成 tasks 数组，不要硬塞进一条。",
            "parameters": {
                "type": "object",
                "properties": {
                    "task_title": {"type": "string", "description": "单条学习任务内容（当只加 1 条时使用），如：第2周 周六（上午）：全真模考"},
                    "tasks": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "批量新增的任务列表（最多 6 条），每条保持简洁单件事",
                    },
                    "plan_name": {"type": "string", "description": "目标学习计划名称关键词，留空则自动选择当前活跃/最新计划"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_plan_task",
            "description": "修改当前用户学习计划中某条已有任务的标题或排期时间，并双向同步到计划 Markdown 文档。",
            "parameters": {
                "type": "object",
                "properties": {
                    "task_keyword": {"type": "string", "description": "用于定位原任务的关键词"},
                    "new_title": {"type": "string", "description": "修改后的完整任务标题，如：第1周 周五：限时完成一套六级真题听力"},
                    "plan_name": {"type": "string", "description": "可选，限定所属学习计划名称关键词"},
                },
                "required": ["task_keyword", "new_title"],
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
            "name": "add_todo",
            "description": "向当前用户的今日待办列表新增一条或多条待办事项。仅在用户明确要求新增/记下待办或提醒任务时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "单条待办事项标题，简洁明确（1-200字）"},
                    "titles": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "可选，多条待办标题数组（最多 5 条）",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_todo",
            "description": "按关键词匹配当前用户的今日待办并修改其标题内容。",
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {"type": "string", "description": "用于定位原待办的关键词"},
                    "new_title": {"type": "string", "description": "修改后的待办标题（1-200字）"},
                },
                "required": ["keyword", "new_title"],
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
    {
        "type": "function",
        "function": {
            "name": "prepare_focus",
            "description": "为用户预设好即将开始的番茄/专注计时时长（5–240 分钟，不会伪造专注完成统计），供用户一键前往专注页直接开始。",
            "parameters": {
                "type": "object",
                "properties": {
                    "minutes": {"type": "integer", "description": "专注时长（5 到 240 的整数分钟），如 2 小时传 120"},
                    "topic": {"type": "string", "description": "可选，本次专注目标主题"},
                },
                "required": ["minutes"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_document",
            "description": "读取当前用户已导入的学习文档正文（包括从 Word .docx、PDF .pdf、Markdown .md 解析的资料），便于分析要点、回答文档问题或据此生成计划。",
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {"type": "string", "description": "可选，文档标题关键词；留空则返回最近更新的一篇文档内容"},
                    "max_chars": {"type": "integer", "description": "可选，读取最大字符数，默认 8000，上限 12000"},
                },
            },
        },
    },
]


def build_agent_prompt_extension(fallback_mode=False):
    base = (
        "【受控修改与文档分析工具能力（已启用）】你可以通过白名单工具替当前用户安全执行十类操作："
        "create_plan（新建完整学习计划并自动拆解任务）、add_plan_task（向已有计划追加单条或数组任务）、"
        "update_plan_task（修改已有计划任务标题）、toggle_plan_task（勾选/恢复计划任务）、"
        "add_todo（新增待办）、update_todo（修改待办）、toggle_todo（勾选/恢复待办）、"
        "add_course（向每周课表新增课程）、prepare_focus（预设 5–240 分钟专注计时，不伪造打卡记录）、"
        "read_document（按标题读取用户已导入的 Word/PDF/Markdown 文档内容并分析或转化成学习计划）。\n"
        "使用规则：\n"
        "1. 意图分流：用户要建立新独立计划时务必调用 create_plan，不要往旧计划乱塞；往已有计划加任务用 add_plan_task；"
        "设置/安排几分钟或几小时专注计时请调用 prepare_focus；纯咨询问答不要随意写库。\n"
        "2. 任务质量规范：每条任务只放一个具体动作（建议 15–45 字，带「第N周 周X」或时段前缀）；若涵盖多个时段或题型，务必拆分成多条放进 tasks 数组，禁止把多段大长句塞在一条任务里。\n"
        "3. 反幻觉硬约束：历史对话文本不包含工具调用轨迹。本轮只要需要新建/修改/勾选/设专注计时，必须真实发起 Function Tool Call；"
        "严禁不调用工具就口头声称「已写进」「加好了」「已创建」「重新帮你写进去」，回答时以系统上下文中的计划/待办列表为唯一事实依据。\n"
        "4. 安全护栏与界面引导：你没有任何删除权限（无法删除计划、任务、待办或课表）。如果用户要求删除或清空数据，必须明确说明「为防误删，AI 助手无删除权限」并请用户到对应页面手动删除；"
        "不要说“左侧导航栏”，在小程序里引导用户点击上方回执卡片或底部导航栏的「专注」「课表」「计划」「统计」查看。"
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


def _norm_text(text):
    return re.sub(r"\s+", " ", str(text or "").strip().lower())


def _norm_compact(text):
    return re.sub(r"\s+", "", str(text or "").lower())


def _match_by_keyword(rows, key_field, keyword):
    kw_norm = _norm_text(keyword)
    kw_compact = _norm_compact(keyword)
    if not kw_compact:
        return []
    matches = [r for r in rows if kw_norm in str(r.get(key_field) or "").lower()]
    if not matches:
        matches = [r for r in rows if kw_compact in _norm_compact(r.get(key_field))]
    return matches


def _clean_task_list(items, limit=10):
    cleaned = []
    seen = set()
    for raw in items or []:
        title = _clean_line(raw, 200)
        title = re.sub(r"^[-*+]\s+\[[ xX]\]\s+", "", title).strip()
        if not title:
            continue
        key = _norm_text(title)
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(title)
        if len(cleaned) >= limit:
            break
    return cleaned


def _append_tasks_markdown(doc_text, plan_name, task_titles):
    task_lines = [f"- [ ] {t}" for t in task_titles if t]
    if not task_lines:
        return str(doc_text or "")
    base = str(doc_text or "").strip()
    block = "\n".join(task_lines)
    if not base:
        return f"# {plan_name or '学习计划'}\n\n## 目标\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n{block}\n"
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
        return f"{base}\n\n## 任务安排\n{block}\n"
    insert_at = len(lines)
    for j in range(sec_start + 1, len(lines)):
        m = re.match(r"^(#{1,6})\s+", lines[j].strip())
        if m and len(m.group(1)) <= sec_level:
            insert_at = j
            break
    while insert_at > sec_start + 1 and not lines[insert_at - 1].strip():
        insert_at -= 1
    for offset, task_line in enumerate(task_lines):
        lines.insert(insert_at + offset, task_line)
    return "\n".join(lines) + "\n"


def _rewrite_task_markdown(doc_text, old_title, new_title=None, done=None):
    active = False
    sec_level = 0
    target_norm = _norm_text(old_title)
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
            m = re.match(r"^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*?)(\r?\n|$)", line)
            if active and m and _norm_text(m[4]) == target_norm:
                mark = ("x" if done else " ") if done is not None else m[2]
                title_text = new_title if new_title is not None else m[4]
                line = m[1] + mark + m[3] + title_text + m[5]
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
        kw_compact = _norm_compact(kw)
        for p in plans:
            if kw_compact in _norm_compact(p.get("name")):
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


def _run_create_plan(session, user_id, args, helpers):
    name = _clean_line(args.get("name"), 120)
    goal = _clean_line(args.get("goal"), 500)
    if not name:
        return {"ok": False, "tool": "create_plan", "label": "学习计划名称不能为空", "error": "计划名称不能为空"}
    if not goal:
        goal = f"按阶段完成「{name}」核心学习任务"

    existing_plans = helpers["user_rows"](session, "Plan", user_id, ["updatedAt"])
    name_compact = _norm_compact(name)
    for p in existing_plans:
        if _norm_compact(p.get("name")) == name_compact:
            return {
                "ok": False,
                "tool": "create_plan",
                "label": f"已存在同名计划「{p['name']}」，可直接向该计划追加任务",
                "error": "已存在同名学习计划",
            }

    description = str(args.get("description") or "").strip()[:2000]
    guidance = str(args.get("guidance") or "").strip()[:2000]
    raw_tasks = args.get("tasks") if isinstance(args.get("tasks"), list) else []
    clean_tasks = _clean_task_list(raw_tasks, limit=10)
    if not clean_tasks:
        clean_tasks = [f"第1周 周一：围绕「{goal[:40]}」完成首轮基础练习（预计 45 分钟）"]

    doc_parts = [
        f"# {name}",
        "",
        "## 目标",
        goal,
        "",
        "## 计划说明",
        description or f"围绕「{name}」分阶段推进，每周安排具体可执行动作与复盘缓冲。",
        "",
        "## 学习指导",
        guidance or "先完成核心练习再复盘错题与薄弱点；若当日精力有限，优先保底核心任务。",
        "",
        "## 任务安排",
        "\n".join(f"- [ ] {t}" for t in clean_tasks),
        "",
    ]
    document = "\n".join(doc_parts)

    plan = helpers["create"](
        session,
        "Plan",
        {
            "userId": user_id,
            "name": name,
            "goal": goal,
            "description": description or None,
            "document": document[:500000],
        },
    )
    helpers["sync_tasks"](session, plan)
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {
        "ok": True,
        "tool": "create_plan",
        "label": f"已新建计划「{plan['name']}」（含 {len(clean_tasks)} 项任务）",
        "planId": plan["id"],
        "planName": plan["name"],
        "taskCount": len(clean_tasks),
        "target": "plan-detail",
    }


def _run_add_todo(session, user_id, args, helpers):
    raw_items = []
    if isinstance(args.get("titles"), list):
        raw_items.extend(args.get("titles"))
    if args.get("title"):
        raw_items.append(args.get("title"))

    candidates = []
    seen = set()
    for item in raw_items:
        title = _clean_line(item, 200)
        if not title:
            continue
        key = _norm_text(title)
        if key in seen:
            continue
        seen.add(key)
        candidates.append(title)
        if len(candidates) >= 5:
            break

    if not candidates:
        return {"ok": False, "tool": "add_todo", "label": "待办内容不能为空", "error": "待办内容不能为空"}

    existing = helpers["user_rows"](session, "Todo", user_id, ["createdAt"])
    existing_pending = {_norm_text(t.get("title")): t for t in existing if not t.get("completed")}

    added = []
    existed = []
    for title in candidates:
        key = _norm_text(title)
        if key in existing_pending:
            existed.append(existing_pending[key])
            continue
        row = helpers["create"](session, "Todo", {"userId": user_id, "title": title, "completed": False})
        added.append(row)

    if added:
        session.commit()
        helpers["cache"].invalidate(user_id)

    if not added and existed:
        return {
            "ok": True,
            "tool": "add_todo",
            "label": f"待办已存在：{existed[0]['title']}",
            "todoId": existed[0]["id"],
            "target": "focus",
        }
    if len(added) == 1:
        return {
            "ok": True,
            "tool": "add_todo",
            "label": f"已添加待办：{added[0]['title']}",
            "todoId": added[0]["id"],
            "target": "focus",
        }
    preview = "、".join(r["title"][:24] for r in added[:2]) + (" 等" if len(added) > 2 else "")
    return {
        "ok": True,
        "tool": "add_todo",
        "label": f"已添加 {len(added)} 条待办：{preview}",
        "addedCount": len(added),
        "target": "focus",
    }


def _run_update_todo(session, user_id, args, helpers):
    keyword = _clean_line(args.get("keyword"), 120)
    new_title = _clean_line(args.get("new_title"), 200)
    if not keyword:
        return {"ok": False, "tool": "update_todo", "label": "缺少原待办关键词", "error": "缺少原待办关键词"}
    if not new_title:
        return {"ok": False, "tool": "update_todo", "label": "修改后的待办内容不能为空", "error": "新标题不能为空"}

    todos = helpers["user_rows"](session, "Todo", user_id, ["createdAt"])
    matches = _match_by_keyword(todos, "title", keyword)
    if not matches:
        return {"ok": False, "tool": "update_todo", "label": f"未找到包含「{keyword}」的待办", "error": "未找到匹配的待办事项"}

    preferred = [t for t in matches if not t.get("completed")]
    target = preferred[0] if preferred else matches[0]
    row = helpers["change"](session, "Todo", target["id"], {"title": new_title})
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {
        "ok": True,
        "tool": "update_todo",
        "label": f"已修改待办：{row['title']}",
        "todoId": row["id"],
        "target": "focus",
    }


def _run_toggle_todo(session, user_id, args, helpers):
    keyword = _clean_line(args.get("keyword"), 120)
    if not keyword:
        return {"ok": False, "tool": "toggle_todo", "label": "缺少待办匹配关键词", "error": "缺少待办匹配关键词"}
    completed = bool(args.get("completed", True))
    todos = helpers["user_rows"](session, "Todo", user_id, ["createdAt"])
    matches = _match_by_keyword(todos, "title", keyword)
    if not matches:
        return {"ok": False, "tool": "toggle_todo", "label": f"未找到包含「{keyword}」的待办", "error": "未找到匹配的待办事项"}
    preferred = [t for t in matches if bool(t.get("completed")) != completed]
    target = preferred[0] if preferred else matches[0]
    row = helpers["change"](session, "Todo", target["id"], {"completed": completed})
    session.commit()
    helpers["cache"].invalidate(user_id)
    action_word = "已完成待办" if completed else "已恢复待办"
    return {
        "ok": True,
        "tool": "toggle_todo",
        "label": f"{action_word}：{row['title']}",
        "todoId": row["id"],
        "target": "focus",
    }


def _run_add_plan_task(session, user_id, args, helpers):
    raw_items = []
    if isinstance(args.get("tasks"), list):
        raw_items.extend(args.get("tasks"))
    if args.get("task_title"):
        raw_items.append(args.get("task_title"))

    candidates = _clean_task_list(raw_items, limit=6)
    if not candidates:
        return {"ok": False, "tool": "add_plan_task", "label": "计划任务内容不能为空", "error": "计划任务内容不能为空"}

    plan_name = _clean_line(args.get("plan_name"), 120)
    plan = _match_plan(helpers["user_rows"], session, user_id, plan_name)
    if not plan:
        msg = f"未找到名称包含「{plan_name}」的学习计划" if plan_name else "当前还没有学习计划，可先让我为你新建一个计划"
        return {"ok": False, "tool": "add_plan_task", "label": msg, "error": msg}

    existing_tasks = [t for t in helpers["user_rows"](session, "PlanTask", user_id, ["createdAt"]) if t.get("planId") == plan["id"]]
    existing_keys = {_norm_text(t.get("title")) for t in existing_tasks}
    to_add = [t for t in candidates if _norm_text(t) not in existing_keys]
    if not to_add:
        return {
            "ok": True,
            "tool": "add_plan_task",
            "label": f"计划「{plan['name']}」已包含该任务：{candidates[0]}",
            "planId": plan["id"],
            "planName": plan["name"],
            "addedCount": 0,
            "target": "plan-detail",
        }

    next_doc = _append_tasks_markdown(plan.get("document"), plan.get("name"), to_add)
    updated_plan = helpers["change"](session, "Plan", plan["id"], {"document": next_doc})
    helpers["sync_tasks"](session, updated_plan)
    session.commit()
    helpers["cache"].invalidate(user_id)
    label = (
        f"已加入计划「{plan['name']}」：{to_add[0]}"
        if len(to_add) == 1
        else f"已向「{plan['name']}」添加 {len(to_add)} 项任务"
    )
    return {
        "ok": True,
        "tool": "add_plan_task",
        "label": label,
        "planId": plan["id"],
        "planName": plan["name"],
        "addedCount": len(to_add),
        "target": "plan-detail",
    }


def _run_update_plan_task(session, user_id, args, helpers):
    keyword = _clean_line(args.get("task_keyword"), 120)
    new_title = re.sub(r"^[-*+]\s+\[[ xX]\]\s+", "", _clean_line(args.get("new_title"), 200)).strip()
    if not keyword:
        return {"ok": False, "tool": "update_plan_task", "label": "缺少原任务关键词", "error": "缺少任务关键词"}
    if not new_title:
        return {"ok": False, "tool": "update_plan_task", "label": "修改后的任务内容不能为空", "error": "新任务标题不能为空"}

    plan_name = _clean_line(args.get("plan_name"), 120)
    plan_filter_ids = None
    if plan_name:
        matched_plan = _match_plan(helpers["user_rows"], session, user_id, plan_name)
        if not matched_plan:
            msg = f"未找到名称包含「{plan_name}」的学习计划"
            return {"ok": False, "tool": "update_plan_task", "label": msg, "error": msg}
        plan_filter_ids = {matched_plan["id"]}

    tasks = helpers["user_rows"](session, "PlanTask", user_id, ["createdAt"])
    scoped = [t for t in tasks if plan_filter_ids is None or t.get("planId") in plan_filter_ids]
    candidates = _match_by_keyword(scoped, "title", keyword)
    if not candidates:
        return {"ok": False, "tool": "update_plan_task", "label": f"未找到包含「{keyword}」的计划任务", "error": "未找到匹配的计划任务"}

    preferred = [t for t in candidates if t.get("status") != "done"]
    target = preferred[0] if preferred else candidates[0]
    old_title = target["title"]

    patch = {"title": new_title}
    if callable(helpers.get("parse_task_order")):
        week_num, day_num = helpers["parse_task_order"](new_title)
        patch["weekNumber"] = week_num
        patch["dayNumber"] = day_num

    updated_task = helpers["change"](session, "PlanTask", target["id"], patch)
    plan = helpers["record"](session, "Plan", id=target["planId"], userId=user_id)
    if plan:
        next_doc = _rewrite_task_markdown(plan.get("document"), old_title, new_title=new_title)
        if next_doc != (plan.get("document") or ""):
            saved_plan = helpers["change"](session, "Plan", plan["id"], {"document": next_doc})
            helpers["change"](session, "Plan", plan["id"], {"tasksSourceHash": helpers["plan_hash"](saved_plan)})
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {
        "ok": True,
        "tool": "update_plan_task",
        "label": f"已修改计划任务：{updated_task['title']}",
        "taskId": updated_task["id"],
        "planId": target["planId"],
        "target": "plan-detail",
    }


def _run_toggle_plan_task(session, user_id, args, helpers):
    keyword = _clean_line(args.get("task_keyword"), 120)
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
    scoped = [t for t in tasks if plan_filter_ids is None or t.get("planId") in plan_filter_ids]
    candidates = _match_by_keyword(scoped, "title", keyword)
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
        next_doc = _rewrite_task_markdown(plan.get("document"), updated_task["title"], done=done)
        if next_doc != (plan.get("document") or ""):
            saved_plan = helpers["change"](session, "Plan", plan["id"], {"document": next_doc})
            helpers["change"](session, "Plan", plan["id"], {"tasksSourceHash": helpers["plan_hash"](saved_plan)})
    session.commit()
    helpers["cache"].invalidate(user_id)
    verb = "已勾选计划任务" if done else "已取消计划任务"
    return {
        "ok": True,
        "tool": "toggle_plan_task",
        "label": f"{verb}：{updated_task['title']}",
        "taskId": updated_task["id"],
        "planId": target["planId"],
        "target": "plan-detail",
    }


def _run_add_course(session, user_id, args, helpers):
    raw_weekday = args.get("weekday")
    if isinstance(raw_weekday, bool):
        return {"ok": False, "tool": "add_course", "label": "星期必须是 1-7 的数字", "error": "星期格式不正确"}
    try:
        weekday = int(raw_weekday)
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

    existing = helpers["user_rows"](session, "CourseSchedule", user_id)
    name_compact = _norm_compact(course_name)
    for row in existing:
        if (
            row.get("weekday") == weekday
            and row.get("startTime") == start_time
            and _norm_compact(row.get("courseName")) == name_compact
        ):
            return {
                "ok": True,
                "tool": "add_course",
                "label": f"课程已存在：周{WEEKDAY_CN[weekday - 1]} {row['courseName']} ({start_time}-{end_time})",
                "courseId": row["id"],
                "target": "schedule",
            }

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
        "target": "schedule",
    }


def _run_prepare_focus(session, user_id, args, helpers):
    raw_minutes = args.get("minutes")
    if isinstance(raw_minutes, bool) or not isinstance(raw_minutes, int) or raw_minutes < 5 or raw_minutes > 240:
        return {
            "ok": False,
            "tool": "prepare_focus",
            "label": "专注时长必须是 5 到 240 分钟之间的整数",
            "error": "专注时长不合法",
        }
    topic = _clean_line(args.get("topic"), 60)
    suffix = f"（{topic}）" if topic else ""
    return {
        "ok": True,
        "tool": "prepare_focus",
        "label": f"已准备好 {raw_minutes} 分钟专注计时{suffix}",
        "target": "focus",
        "minutes": raw_minutes,
    }


def _run_read_document(session, user_id, args, helpers):
    keyword = _clean_line(args.get("keyword"), 120)
    raw_max = args.get("max_chars", 8000)
    try:
        max_chars = 8000 if isinstance(raw_max, bool) else int(raw_max)
    except (TypeError, ValueError):
        max_chars = 8000
    max_chars = max(500, min(max_chars, 12000))

    docs = helpers["user_rows"](session, "Document", user_id, ["updatedAt"])
    if not docs:
        return {
            "ok": False,
            "tool": "read_document",
            "label": "当前还没有导入任何学习文档",
            "error": "暂无已导入文档",
        }

    target = docs[0]
    if keyword:
        matches = _match_by_keyword(docs, "title", keyword)
        if not matches:
            return {
                "ok": False,
                "tool": "read_document",
                "label": f"未找到标题包含「{keyword}」的文档",
                "error": "未找到匹配文档",
            }
        target = matches[0]

    full_content = str(target.get("content") or "")
    truncated = len(full_content) > max_chars
    snippet = full_content[:max_chars]
    return {
        "ok": True,
        "tool": "read_document",
        "label": f"已读取文档「{target['title']}」（{len(full_content)} 字）",
        "documentId": target["id"],
        "title": target["title"],
        "content": snippet,
        "truncated": truncated,
    }


TOOL_HANDLERS = {
    "create_plan": _run_create_plan,
    "add_plan_task": _run_add_plan_task,
    "update_plan_task": _run_update_plan_task,
    "toggle_plan_task": _run_toggle_plan_task,
    "add_todo": _run_add_todo,
    "update_todo": _run_update_todo,
    "toggle_todo": _run_toggle_todo,
    "add_course": _run_add_course,
    "prepare_focus": _run_prepare_focus,
    "read_document": _run_read_document,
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
    safe_args = {
        str(k)[:40]: (
            [_clean_line(item, 80) for item in v[:6]]
            if isinstance(v, list)
            else (_clean_line(v, 160) if isinstance(v, str) else v)
        )
        for k, v in list(args.items())[:10]
    }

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


def detect_unverified_write_claim(user_text, assistant_text):
    """当本轮未执行任何工具时，检查是否存在“假声称已写入”或“明确修改请求被漏调工具”的情况。"""
    reply = str(assistant_text or "").strip()
    if REFUSAL_GUARD_RE.search(reply):
        return False

    cleaned_reply = NEGATED_CLAIM_RE.sub("", reply)
    if FAKE_WRITE_CLAIM_RE.search(cleaned_reply):
        return True

    prompt = str(user_text or "").strip()
    if EXPLICIT_WRITE_INTENT_RE.search(prompt) and not NEGATED_CLAIM_RE.search(reply):
        return True
    return False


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
    compact = []
    for a in actions or []:
        if not a or not a.get("label"):
            continue
        item = {
            "tool": str(a.get("tool") or ""),
            "ok": bool(a.get("ok")),
            "label": _clean_line(a.get("label"), 140),
        }
        if a.get("target"):
            item["target"] = str(a["target"])[:32]
        if a.get("planId"):
            item["planId"] = str(a["planId"])[:80]
        if isinstance(a.get("minutes"), int) and not isinstance(a.get("minutes"), bool):
            item["minutes"] = a["minutes"]
        compact.append(item)
    if not compact:
        return ""
    raw = json.dumps(compact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return base64.b64encode(raw).decode("ascii")
