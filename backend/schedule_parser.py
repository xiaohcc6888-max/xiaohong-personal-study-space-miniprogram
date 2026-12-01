"""Python port of the personal version's normalized timetable text parser."""
import re

PERIODS=[("08:05","08:50"),("08:50","09:35"),("09:45","10:30"),("10:40","11:25"),("11:25","12:10"),("13:20","14:05"),("14:10","14:55"),("15:05","15:50"),("15:55","16:40"),("18:00","18:45"),("18:50","19:35"),("19:40","20:25")]
DETAIL=r"周数|校区|课程地点|课地点|场地|教师|教学班组成|学班组成|班级"

# 预编译具名正则常量：将课程名清洗逻辑按语义拆分为独立阶段，便于单测与维护
DECORATION_RE = re.compile(r"[★☆○〇●()（）【】\[\]]")
DETAIL_SUFFIX_RE = re.compile(r"(?:" + DETAIL + r")\s*[:：].*$")
PERIOD_RE = re.compile(r"(?:第\s*)?\d{1,2}(?:\s*[-—至]\s*\d{1,2})?\s*节")
WEEK_RE = re.compile(r"(?:第\s*)?\d+(?:\s*[-—至]\s*\d+)?\s*周(?:[\s,，、./]*\d+(?:\s*[-—至]\s*\d+)?\s*周?)*")
CLASS_PREFIX_RE = re.compile(r"^(?:数科|护理|历史|预防医学|防医学|经亨颐|科|理)\d{2,3}[;；,，]?\s*")
NOISE_KEYWORD_RE = re.compile(r"校区|教师|场地|教学班|学班|号楼|周数")


def strip_decorations(value: str) -> str:
    """去除课程名两侧的星号、括号及装饰符号。"""
    return DECORATION_RE.sub("", value)


def strip_detail_suffix(value: str) -> str:
    """剥离行内附带的“校区/场地/教师/教学班组成”等详情后缀。"""
    return DETAIL_SUFFIX_RE.sub("", value).strip()


def strip_period_and_weeks(value: str) -> str:
    """剥离内嵌的“第X-Y节”与“X-Y周”时间段描述。"""
    without_period = PERIOD_RE.sub("", value)
    return WEEK_RE.sub("", without_period)


def strip_class_prefixes(value: str) -> str:
    """循环去除教务课表折行残留的学院/专业班号前缀（如“数科242”、“经亨颐241”）。"""
    cleaned = value
    for _ in range(6):
        cleaned = CLASS_PREFIX_RE.sub("", cleaned)
    return cleaned


def clean_name(value):
    """按“去装饰 -> 剥详情 -> 剥节周 -> 清班号前缀”四段管线清洗课程名。"""
    name = strip_decorations(value)
    name = strip_detail_suffix(name)
    name = strip_period_and_weeks(name)
    name = strip_class_prefixes(name)
    name = name.strip("-—至 :：;；/,，.。")
    if NOISE_KEYWORD_RE.search(name) or len(name) < 2:
        return ""
    return name


def junk(name):
    if re.fullmatch(r"(?:周|星期)[一二三四五六日天]",name):return True
    return (
        not name
        or len(name)<2
        or len(name)>30
        or bool(re.match(r"^\d",name))
        or bool(re.search(r"校区|投区|教师|场地|教学班|学班|号楼|周数|输出PDF|表格|列表|个人课表查询|节次|第\d学期|添加|我的课程安排|空白课表|经亨颐|预防医学|防医学",name))
        or bool(re.search(r"[\u4e00-\u9fff]\s*\d{2,3}|\d{2,3}\s*[\u4e00-\u9fff]",name) and re.search(r"数科|数料|护理|历史|医学|经|科|理|班|组成",name))
        or bool(re.search(r"[\u4e00-\u9fff]\s*\d{3}|\d{3}\s*[\u4e00-\u9fff]",name))
        or bool(re.search(r"[:：]",name))
        or bool(re.search(r"\d+\s*[-—至]\s*\d+\s*节|\d+\s*[-—至]?\s*\d*\s*周",name))
        or not re.search(r"[\u4e00-\u9fff]",name)
        or bool(re.fullmatch(r"[\d:\-\s节周,，、./第]+",name))
        or bool(re.fullmatch(r"(?:第\s*)?\d*\s*(?:[-—至]\s*\d*\s*)?节?",name))
    )


def period_range(line):
    m=re.search(r"第?\s*(\d{1,2})(?:\s*[-—至]\s*(\d{1,2}))?\s*节",line)
    if not m:m=re.fullmatch(r"(?:第\s*)?(\d{1,2})(?:\s*[-—至]\s*(\d{1,2})?)?\s*节?",line.strip())
    if not m:return None
    a=int(m[1]);b=int(m[2]) if m[2] else a+1 if re.search(r"[-—至]",m[0]) else a
    return (a,b) if 1<=a<=b<=len(PERIODS) else None


def detail(text,label):
    for pattern,replacement in [(r"场\s+地","场地"),(r"教\s+师","教师"),(r"校\s+区","校区"),(r"教\s+学班组成","教学班组成")]:text=re.sub(pattern,replacement,text)
    m=re.search(label+r"\s*[:：]\s*([^;；|｜/]+?)(?=\s*(?:/|｜|\s+(?:"+DETAIL+r")\s*[:：])|$)",text)
    return m[1].strip() if m else None


def join_lines(lines):
    if not lines:return ""
    joined=lines[0]
    first_has_detail=bool(re.search(r"(?:"+DETAIL+r")\s*[:：]",lines[0]))
    for idx,part in enumerate(lines[1:],1):
        if not part:continue
        if (idx==1 and not first_has_detail) or re.match(r"^(?:"+DETAIL+r")\s*[:：]",part) or re.match(r"^[（(]\s*\d+\s*[-—至]?\s*\d*\s*节",part):
            joined+=" "+part
            continue
        prev,cur=joined[-1],part[0]
        if (not prev.isascii()) or (not cur.isascii()) or prev in "/:：" or cur in "/:：":
            joined+=part
        else:
            joined+=" "+part
    return joined


def parse_text(text):
    results=[];day=None;slots=None;ready=False;pending=None;queued=None
    def flush():
        nonlocal pending
        if not pending:return
        if not junk(pending["name"]):
            a,b=pending["slots"];details=join_lines(pending["lines"])
            override=re.search(r"[（(]\s*(\d{1,2})\s*-\s*(\d{1,2})\s*节\s*[）)]",details)
            if override and 1<=int(override[1])<=int(override[2])<=12:a,b=int(override[1]),int(override[2])
            times=pending.get("times") or []
            results.append({"weekday":pending["day"],"courseName":pending["name"],"period":f"第{a}节" if a==b else f"第{a}-{b}节","startTime":times[0] if times else PERIODS[a-1][0],"endTime":times[-1] if times else PERIODS[b-1][1],"classroom":detail(details,r"(?:课程地点|课地点|场地)"),"teacher":detail(details,"教师")})
        pending=None
    for line in [re.sub(r"\s+"," ",s).strip() for s in text.splitlines() if s.strip()]:
        line=re.sub(r"[|｜]"," ",line);m=re.search(r"(?:周|星期)([一二三四五六日天])",line)
        if m:
            next_day="一二三四五六日".index("日" if m[1]=="天" else m[1])+1
            if day!=next_day:flush();queued=None;slots=None;ready=False
            day=next_day
        if not day:continue
        matches=list(re.finditer(r"\d{1,2}\s*[:：]\s*\d{2}",line));times=[re.sub(r"\s","",m[0]).replace("：",":").zfill(5) for m in matches]
        inline=period_range(line)
        before=line[:matches[0].start()] if matches else ""
        after=line[matches[-1].end():].strip() if matches else re.sub(r"(?:周|星期)[一二三四五六日天]","",line)
        name=clean_name((after or before) if times else (before or after))
        if inline and re.fullmatch(r"(?:第\s*)?\d+(?:\s*[-—至]\s*\d*)?\s*节?",line):name=""
        has_detail_label=bool(re.search(r"(?:"+DETAIL+r")\s*[:：]",line))
        is_period_week_detail=bool(re.match(r"^[（(]?\s*\d{1,2}(?:\s*[-—至]\s*\d{1,2})?\s*节[）)]?\s*(?:第?\s*\d|.*周|.*[/／])",line))
        is_detail_continuation=bool((pending or queued) and not times and not inline and has_detail_label and re.search(r"[/／]\s*(?:"+DETAIL+r")\s*[:：]",line))
        if ((has_detail_label or is_period_week_detail) and (not name or junk(name))) or (is_period_week_detail and (pending or queued) and not times) or is_detail_continuation:
            if pending:
                pending["lines"].append(line)
            elif queued:
                queued["lines"].append(line)
                if inline:pending={**queued,"slots":inline};queued=None;slots=inline;ready=False
            continue
        active=inline
        if not active and len(times)>=2:
            starts=[i for i,p in enumerate(PERIODS) if p[0]==times[0]];ends=[i for i,p in enumerate(PERIODS) if p[1]==times[-1]]
            if starts and ends and ends[0]>=starts[0]:active=(starts[0]+1,ends[0]+1)
        if active and name and not junk(name):
            queued=None;flush();pending={"day":day,"slots":active,"name":name,"lines":[line],"times":times};slots=active;ready=False;continue
        if inline and not name:
            flush();slots=inline
            if queued:pending={**queued,"slots":inline};queued=None;ready=False
            else:ready=True
            continue
        if has_detail_label:
            if pending:pending["lines"].append(line)
            elif queued:queued["lines"].append(line)
            continue
        if (pending or queued) and (len(line)<=2 or bool(re.search(r"教学班|学班|经亨颐|预防医学|防医学",line))):(pending or queued)["lines"].append(line);continue
        name=clean_name(line)
        if junk(name):continue
        if not slots or not ready:
            flush();queued={"day":day,"name":name,"lines":[line],"times":times};continue
        flush();pending={"day":day,"slots":slots,"name":name,"lines":[line],"times":times};ready=False
    if queued and slots:pending={**queued,"slots":slots}
    flush();return results
