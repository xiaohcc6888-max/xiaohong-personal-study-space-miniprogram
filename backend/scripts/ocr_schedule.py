"""
课表截图 OCR 工具
================
使用 RapidOCR 识别课表截图，并按星期、节次重建为导入器可读的纯文本。

支持两种常见版式：
1. 表格课表：表头横向为星期一~星期日，左侧纵列为节次 1~12
2. 列表课表：左侧纵向“星期X”，右侧为节次与课程详情

python scripts/ocr_schedule.py <图片路径> <输出txt路径>
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass


@dataclass
class Box:
    text: str
    left: float
    top: float
    right: float
    bottom: float

    @property
    def center_x(self) -> float:
        return (self.left + self.right) / 2

    @property
    def center_y(self) -> float:
        return (self.top + self.bottom) / 2


@dataclass
class Row:
    boxes: list[Box]

    @property
    def center_y(self) -> float:
        return sum(box.center_y for box in self.boxes) / len(self.boxes)

    @property
    def text(self) -> str:
        return " ".join(box.text for box in sorted(self.boxes, key=lambda item: item.left)).strip()


WEEKDAY_CHARS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7}


def normalise_text(value: str) -> str:
    return (
        value.replace("：", ":")
        .replace("－", "-")
        .replace("—", "-")
        .replace("–", "-")
        .replace("至", "-")
        .replace("／", "/")
        .replace("（", "(")
        .replace("）", ")")
        .strip()
    )


def load_boxes(image_path: str) -> tuple[list[Box], int, int]:
    try:
        from PIL import Image
        from rapidocr_onnxruntime import RapidOCR
    except ImportError as error:
        raise RuntimeError("JPG/PNG 识别需要安装 rapidocr_onnxruntime 和 Pillow") from error

    with Image.open(image_path) as image:
        width, height = image.size

    result, _ = RapidOCR()(image_path)
    boxes: list[Box] = []
    for item in result or []:
        if len(item) < 2 or len(item[0]) < 4:
            continue
        text = normalise_text(str(item[1]))
        if not text:
            continue
        points = item[0]
        xs = [float(point[0]) for point in points]
        ys = [float(point[1]) for point in points]
        boxes.append(Box(text, min(xs), min(ys), max(xs), max(ys)))
    return boxes, width, height


def weekday_from_text(text: str) -> int | None:
    match = re.search(r"(?:星期|周)([一二三四五六日天])", text)
    if not match:
        return None
    return WEEKDAY_CHARS[match.group(1)]


def is_weekday_box(box: Box) -> bool:
    return weekday_from_text(box.text) is not None


def is_detail_text(text: str) -> bool:
    if re.search(r"(?:周数|校区|课程地点|课地点|场地|教师|教学班组成|班级)\s*[:：]", text):
        return True
    # OCR 常把“教学班组成”截断成“学班组成/班组成/组成”
    if re.search(r"(?:学班组成|班组成|组成)\s*[:：]", text):
        return True
    return False


def is_junk_ui_text(text: str) -> bool:
    junk = (
        "输出PDF", "表格", "列表", "个人课表查询", "节次", "第1学期", "第2学期",
        "洪东周课表", "周课表", "+添加", "添加", "我的课程安排", "空白课表模板",
        "拖入", "松开", "识别", "保存课程",
    )
    if any(token in text for token in junk):
        return True
    t = text.replace(" ", "").replace("+", "")
    if t in {"添加", "实验", "实践", "论", "验", "践"}:
        return True
    if re.fullmatch(r"[:：;；,，.。|｜/\\]+", t):
        return True
    if re.match(r"^[:：]", t) and len(t) <= 8:
        return True
    if re.match(r"^[+＋]?添加$", text.replace(" ", "")):
        return True
    # 应用课表 UI 的时间段文案
    if re.fullmatch(r"\d{1,2}:\d{2}", text.replace(" ", "")):
        return True
    if t.startswith("实验") or t.startswith("实践") or t.endswith("实验") or t.endswith("实践"):
        if len(t) <= 10:
            return True
    return False


def period_token(text: str) -> tuple[int, int | None] | None:
    value = normalise_text(text).replace(" ", "")
    match = re.fullmatch(r"(?:第)?(\d{1,2})(?:-(\d{1,2})?)?(?:节)?", value)
    if not match:
        return None
    start = int(match.group(1))
    end = int(match.group(2)) if match.group(2) else None
    if start < 1 or start > 12 or (end is not None and (end < start or end > 12)):
        return None
    return start, end


def inline_period_range(text: str) -> tuple[int, int] | None:
    norm = normalise_text(text)
    match = re.search(r"\(?(\d{1,2})\s*-\s*(\d{1,2})\s*节\)?", norm)
    if not match:
        match = re.search(r"[（(]\s*(\d{1,2})\s*-\s*(\d{1,2})\s*[）)]\s*(?:第?\s*\d|.*周)", norm)
    if not match:
        match = re.search(r"\(?第?\s*(\d{1,2})\s*节\)?", norm)
        if not match:
            return None
        start = int(match.group(1))
        return (start, start) if 1 <= start <= 12 else None
    start, end = int(match.group(1)), int(match.group(2))
    if 1 <= start <= end <= 12:
        return start, end
    return None


def is_period_box(box: Box, width: int) -> bool:
    text = normalise_text(box.text).replace(" ", "")
    if box.left / width > 0.34:
        return False
    return re.fullmatch(r"(?:第)?\d{1,2}(?:-\d{0,2})?(?:节)?", text) is not None


def group_rows(boxes: list[Box], y_tol: float = 24) -> list[Row]:
    rows: list[Row] = []
    for box in sorted(boxes, key=lambda item: (item.center_y, item.left)):
        row = next((candidate for candidate in reversed(rows) if abs(candidate.center_y - box.center_y) <= y_tol), None)
        if row is None:
            rows.append(Row([box]))
        else:
            row.boxes.append(box)
    return rows


def is_course_title_row(row: Row, width: int) -> bool:
    text = row.text
    if not text or is_detail_text(text) or "星期" in text or "节次" in text:
        return False
    if is_junk_ui_text(text):
        return False
    if (re.search(r"\d{3}", text) and (";" in text or "；" in text)) or "经亨颐" in text:
        return False
    return min(box.left for box in row.boxes) / width > 0.30


def detect_vertical_weekday_bands(image_path: str, width: int, height: int) -> list[tuple[float, float]]:
    """补充检测低对比度的星期栏，避免灰色“星期四”漏检。"""
    try:
        import cv2
        import numpy as np
    except ImportError:
        return []

    image = cv2.imread(image_path, cv2.IMREAD_GRAYSCALE)
    if image is None:
        return []
    x1, x2 = int(width * 0.06), int(width * 0.14)
    crop = image[int(height * 0.20):int(height * 0.98), x1:x2]
    dark_rows = (crop < 170).sum(axis=1)
    active = np.where(dark_rows > max(2, int(crop.shape[1] * 0.04)))[0]
    runs: list[list[int]] = []
    for row in active:
        if not runs or row > runs[-1][-1] + 55:
            runs.append([int(row)])
        else:
            runs[-1].append(int(row))

    bands: list[tuple[float, float]] = []
    for run in runs:
        top, bottom = run[0] + height * 0.20, run[-1] + height * 0.20
        if bottom - top < 130:
            continue
        if not bands or top - bands[-1][1] > 80:
            bands.append((top, bottom))
        else:
            bands[-1] = (bands[-1][0], bottom)
    return bands


# ---------------------------------------------------------------------------
# 表格课表（横表头：星期为列，节次为行）
# 核心思路：先把内容按「星期列」归属，再在列内按纵向间隙聚成单元格，
# 最后用左侧节次行中心把每个单元格映射到节次区间。这样多行/跨节单元格
# 不会被拆成多门课。
# ---------------------------------------------------------------------------

def find_table_weekday_headers(boxes: list[Box], height: int) -> list[Box]:
    candidates: list[Box] = []
    for box in boxes:
        day = weekday_from_text(box.text)
        if not day or is_junk_ui_text(box.text):
            continue
        if box.top > height * 0.40:
            continue
        candidates.append(box)
    if not candidates:
        return []

    candidates.sort(key=lambda item: (item.center_y, item.left))
    header: list[Box] = [candidates[0]]
    for box in candidates[1:]:
        if abs(box.center_y - header[0].center_y) <= max(40.0, height * 0.035):
            header.append(box)

    header.sort(key=lambda item: item.center_x)
    unique: list[Box] = []
    for box in header:
        if not unique or box.center_x - unique[-1].center_x > 36:
            unique.append(box)
    return unique


def find_table_period_rows(boxes: list[Box], width: int) -> list[Box]:
    """左侧节次列的 1..12 数字。"""
    rows: list[tuple[int, Box]] = []
    for box in boxes:
        if box.left > width * 0.16:
            continue
        text = box.text.replace(" ", "")
        if text in {"节次", "节", "第1学期", "1/2"}:
            continue
        parsed = period_token(text)
        if not parsed:
            continue
        # 只要单节数字 1..12
        if parsed[1] is not None and parsed[0] != parsed[1]:
            continue
        if "节" in text and len(text) > 3:
            continue
        rows.append((parsed[0], box))
    rows.sort(key=lambda item: item[1].center_y)
    unique: list[tuple[int, Box]] = []
    for num, box in rows:
        if unique and (num == unique[-1][0] or abs(box.center_y - unique[-1][1].center_y) <= 4):
            continue
        unique.append((num, box))
    return [box for _, box in unique]


def is_table_layout(boxes: list[Box], width: int, height: int) -> bool:
    headers = find_table_weekday_headers(boxes, height)
    if len(headers) < 3:
        return False
    if len(find_table_period_rows(boxes, width)) >= 2:
        return True
    header_bottom = max(box.bottom for box in headers)
    return any(inline_period_range(box.text) for box in boxes if box.bottom > header_bottom)


def column_bounds(headers: list[Box], width: int, period_col_right: float) -> list[tuple[float, float]]:
    centers = [box.center_x for box in headers]
    bounds: list[tuple[float, float]] = []
    for index, center in enumerate(centers):
        left = period_col_right if index == 0 else (centers[index - 1] + center) / 2
        right = width if index == len(centers) - 1 else (center + centers[index + 1]) / 2
        # 略微放宽边界，避免贴边文字漏归类
        bounds.append((left - 4, right + 4))
    return bounds


def period_centers(period_rows: list[Box]) -> list[float]:
    return [box.center_y for box in period_rows]


def map_span_to_periods(cluster_top: float, cluster_bottom: float, centers: list[float]) -> tuple[int, int]:
    """把单元格纵向范围映射到节次 [start, end]（1-based）。"""
    inside = [i for i, cy in enumerate(centers) if cluster_top - 10 <= cy <= cluster_bottom + 10]
    if inside:
        return inside[0] + 1, inside[-1] + 1
    # 全部落在空隙时，取最近的节次
    mid = (cluster_top + cluster_bottom) / 2
    nearest = min(range(len(centers)), key=lambda i: abs(centers[i] - mid)) if centers else 0
    return nearest + 1, nearest + 1


def row_bands_from_centers(centers: list[float], height: float) -> list[tuple[float, float]]:
    """节次行中心 → 每行的纵向 [top, bottom] 带。"""
    bands: list[tuple[float, float]] = []
    for i, cy in enumerate(centers):
        top = 0.0 if i == 0 else (centers[i - 1] + cy) / 2
        bottom = height if i == len(centers) - 1 else (cy + centers[i + 1]) / 2
        bands.append((top, bottom))
    return bands


def assign_row_index(box: Box, bands: list[tuple[float, float]]) -> int | None:
    cy = box.center_y
    for i, (top, bottom) in enumerate(bands):
        if top - 2 <= cy <= bottom + 2:
            return i
    if not bands:
        return None
    return min(range(len(bands)), key=lambda i: abs((bands[i][0] + bands[i][1]) / 2 - cy))


def join_cluster_text(cluster: list[Box]) -> list[str]:
    """单元格内文本合并为逻辑行，并修复 OCR 断裂标签。"""
    # 表格单元格内行距较紧，用更小的 y 容差，避免整格被并成一行
    rows = group_rows(cluster, y_tol=14)
    lines: list[str] = []
    for row in rows:
        parts = [box.text for box in sorted(row.boxes, key=lambda item: item.left)]
        merged = ""
        for part in parts:
            if not merged:
                merged = part
                continue
            prev, cur = merged[-1], part[0]
            if not prev.isascii() or not cur.isascii():
                merged += part
            elif prev in "([/{ " or cur in ")]}/":
                merged += part
            else:
                merged += " " + part
        merged = normalise_text(merged).strip()
        if merged:
            lines.append(merged)

    repaired: list[str] = []
    join_pairs = (
        ("场", "地"), ("教", "师"), ("教", "学班"), ("教", "学班组成"),
        ("课", "程地点"), ("课", "地点"), ("校", "区"), ("学班", "组成"),
    )
    for line in lines:
        if repaired:
            prev = repaired[-1]
            for head, tail in join_pairs:
                if prev.endswith(head) and line.startswith(tail):
                    repaired[-1] = prev + line
                    break
            else:
                repaired.append(line)
        else:
            repaired.append(line)
    return repaired


def is_class_roster_fragment(text: str) -> bool:
    t = normalise_text(text).strip()
    if not t:
        return False
    if re.search(r"教学班|学班组成|班组成|连组成|维成.*?\d|经亨颐|预防医学|防医学", t):
        return True
    if re.search(r"(?:数科|数料|护理|历史)\s*\d{2,3}", t):
        return True
    if re.search(r"[)）]\s*\d{2,3}", t):
        return True
    if re.search(r"[;；]\s*(?:[\u4e00-\u9fff]{1,6}\s*)?\d{2,3}", t):
        return True
    if re.search(r"[\u4e00-\u9fff]{1,6}\d{3}(?:$|[;；,，\s\u4e00-\u9fff])", t):
        return True
    if re.match(r"^[)）(（;；,，.\s]*\d{2,3}[;；,，.\s]*[\u4e00-\u9fff]", t):
        return True
    if re.fullmatch(r"[)）(（;；,，.\s\d]{1,6}", t):
        return True
    if re.search(r"[（(]\s*数学\s*$", t):
        return True
    return False


def looks_like_detail_fragment(text: str) -> bool:
    if is_detail_text(text) or is_class_roster_fragment(text):
        return True
    if re.search(r"(?:校区|场地|教师|教学班|学班|号楼)\s*[:：]?", text):
        return True
    if re.search(r"(?:校区|场地|教师|周|号楼|楼)\s*[:：]", text) and len(text) < 100:
        return True
    if re.match(r"^[\u4e00-\u9fff]{1,2}\s*/\s*(?:教学班|学班|班组成|组成|场地|教师|校区)", text):
        return True
    if re.match(r"^前/场地", text) or re.match(r"^\d{2,4}/(?:教师|教学班|校区|场地)", text):
        return True
    if re.match(r"^[地师组成班级学教场地周校]+[:：]", text):
        return True
    if re.fullmatch(r"(?:第)?\d+(?:-\d+)?周(?:,.+)?", text.replace(" ", "")):
        return True
    # “(1-3节)1-3周,5-7周...” 这类节次+周次说明
    if re.search(r"[（(]\s*\d+\s*-\s*\d+\s*节\s*[）)]", text) and re.search(r"周", text):
        return True
    # 以节次标记开头且后面还有周次/校区等
    if re.match(r"^[（(]?\s*\d{1,2}(?:\s*-\s*\d{1,2})?\s*节[）)]?", text) and re.search(r"周|校区|教师|场地|/", text):
        return True
    return False


def clean_table_course_title(value: str) -> str:
    text = normalise_text(value)
    # 只去节次括号和装饰符，不做过度截断
    text = re.sub(r"[（(]\s*\d+\s*-\s*\d+\s*节\s*[）)]", " ", text)
    text = re.sub(r"[（(]\s*第?\s*\d+\s*节\s*[）)]", " ", text)
    # 标签及其后内容：有冒号才截断
    text = re.sub(r"(?:周数|校区|课程地点|课地点|场地|教师|教学班组成|学班组成|班组成|班级|组成)\s*[:：].*$", "", text).strip()
    # 开头连续班级代码
    for _ in range(6):
        stripped = re.sub(r"^(?:数科|护理|历史|预防医学|防医学|经亨颐|科)\d{2,3}\s*[;；,，]?\s*", "", text)
        if stripped == text:
            break
        text = stripped
    text = re.sub(r"[★☆○〇●()（）【】\[\]]", "", text).strip()
    return re.sub(r"\s+", "", text).strip(" ,，、/;；")


def looks_like_course_title(text: str) -> bool:
    if not text or looks_like_detail_fragment(text) or is_class_roster_fragment(text):
        return False
    # 详情残留：即使没有冒号也不能当课名
    if re.search(r"校区|教师|场地|教学班|学班|号楼|周数|教学班组成|经亨颐|预防医学|防医学", text):
        return False
    if "/" in text or ";" in text or "；" in text:
        return False
    if re.search(r"\d{3}", text):
        return False
    if re.match(r"^[)）(（;；,，.\s]*\d", text):
        return False
    if re.search(r"(?:^|[^一-龥])(?:节|周)+(?:周|节|校|场|教)", text) and "课" not in text:
        return False
    if len(text) < 2 or len(text) > 30:
        return False
    if re.fullmatch(r"[\d:\-\s节周,]+", text):
        return False
    # 必须含中文
    if not re.search(r"[一-龥]", text):
        return False
    return True


def join_detail_parts(parts: list[str]) -> str:
    if not parts:
        return ""
    detail = parts[0]
    for part in parts[1:]:
        if not part:
            continue
        prev, cur = detail[-1], part[0]
        if not prev.isascii() or not cur.isascii() or prev in "([/{:" or cur in ")]}/:":
            detail += part
        else:
            detail += " " + part
    for head, tail in (("场", "地"), ("教", "师"), ("教", "学班组成"), ("教", "学班"), ("课", "程地点"), ("课", "地点"), ("校", "区"), ("学班", "组成")):
        detail = detail.replace(f"{head} {tail}", f"{head}{tail}")
    return detail


def _merge_row_boxes(row: Row) -> str:
    parts = [box.text for box in sorted(row.boxes, key=lambda item: item.left)]
    merged = ""
    for part in parts:
        if not part:
            continue
        if not merged:
            merged = part
            continue
        prev, cur = merged[-1], part[0]
        if not prev.isascii() or not cur.isascii() or prev in "([/{: " or cur in ")]}/:":
            merged += part
        else:
            merged += " " + part
    return normalise_text(merged).strip()


def rebuild_table_schedule_text(boxes: list[Box], width: int, height: int) -> str:
    headers = find_table_weekday_headers(boxes, height)
    if not headers:
        return ""
    period_rows = find_table_period_rows(boxes, width)
    period_anchors: list[tuple[int, float]] = []
    for box in period_rows:
        parsed = period_token(box.text)
        if parsed:
            period_anchors.append((parsed[0], box.center_y))
    period_anchors.sort(key=lambda item: item[1])

    if period_rows:
        period_col_right = max(box.right for box in period_rows) + 8
    else:
        period_label = next((b for b in boxes if b.left < width * 0.2 and "节次" in b.text), None)
        period_col_right = (period_label.right + 8) if period_label else max(0.0, headers[0].left - 6)

    cols = column_bounds(headers, width, period_col_right)
    weekdays = [weekday_from_text(h.text) or (i + 1) for i, h in enumerate(headers)]
    n_cols = len(cols)

    header_bottom = max(box.bottom for box in headers)
    if period_rows and (len(period_anchors) >= 6 or max(p for p, _ in period_anchors) >= 10):
        table_bottom = max(box.bottom for box in period_rows) + max(80.0, height * 0.08)
    else:
        table_bottom = height * 0.94
    used_ids = {id(box) for box in headers} | {id(box) for box in period_rows}

    def nearest_col(box: Box) -> int:
        for j, (left, right) in enumerate(cols):
            if left <= box.center_x <= right:
                return j
        return min(range(n_cols), key=lambda j: abs(box.center_x - headers[j].center_x))

    col_buckets: list[list[Box]] = [[] for _ in range(n_cols)]
    for box in boxes:
        if id(box) in used_ids or is_junk_ui_text(box.text):
            continue
        if box.bottom < header_bottom + 2:
            continue
        if box.top > table_bottom:
            continue
        if box.right < period_col_right - 4 and not is_detail_text(box.text):
            if period_token(box.text.replace(" ", "")) is None and len(box.text) <= 2:
                continue
        col_buckets[nearest_col(box)].append(box)

    output: list[str] = []
    for col, day in enumerate(weekdays):
        col_boxes = col_buckets[col]
        if not col_boxes:
            continue

        heights = sorted(max(1.0, box.bottom - box.top) for box in col_boxes)
        median_h = heights[len(heights) // 2]
        y_tol = max(3.0, min(18.0, median_h * 0.45))

        visual_rows = group_rows(col_boxes, y_tol=y_tol)
        merged_rows: list[tuple[float, float, str]] = []
        for row in visual_rows:
            line = _merge_row_boxes(row)
            if not line:
                continue
            row_top = min(b.top for b in row.boxes)
            row_bottom = max(b.bottom for b in row.boxes)
            merged_rows.append((row_top, row_bottom, line))

        entries: list[tuple[int, int, str, str]] = []
        current: dict | None = None

        def flush_current():
            nonlocal current
            if not current or not current["title"]:
                current = None
                return
            pr = current["period_range"]
            if pr:
                start = max(1, min(12, pr[0]))
                end = max(start, min(12, pr[1]))
            else:
                overlapping = [
                    p
                    for p, cy in period_anchors
                    if current["top"] - median_h <= cy <= current["bottom"] + median_h
                ]
                if overlapping:
                    start, end = overlapping[0], overlapping[-1]
                elif period_anchors:
                    mid = (current["top"] + current["bottom"]) / 2
                    nearest_p = min(period_anchors, key=lambda item: abs(item[1] - mid))[0]
                    start = end = nearest_p
                else:
                    start = end = 1
            entries.append((start, end, current["title"], join_detail_parts(current["detail_parts"])))
            current = None

        for row_top, row_bottom, line in merged_rows:
            found_period = inline_period_range(line)
            is_detail = (
                looks_like_detail_fragment(line)
                or bool(re.search(r"\d+\s*-\s*\d+\s*周", line))
                or "/校区" in line
                or "周数" in line
                or is_class_roster_fragment(line)
            )
            candidate = clean_table_course_title(line)
            is_title = (not is_detail) and looks_like_course_title(candidate)

            if is_title and not found_period:
                if (
                    current is not None
                    and not current["detail_parts"]
                    and current["period_range"] is None
                    and row_top - current["bottom"] <= max(6.0, median_h * 0.75)
                    and candidate != current["title"]
                    and len(current["title"]) + len(candidate) <= 24
                ):
                    current["title"] += candidate
                    current["bottom"] = max(current["bottom"], row_bottom)
                else:
                    flush_current()
                    current = {
                        "title": candidate,
                        "detail_parts": [],
                        "period_range": None,
                        "top": row_top,
                        "bottom": row_bottom,
                    }
            elif found_period and not is_detail and looks_like_course_title(candidate):
                flush_current()
                current = {
                    "title": candidate,
                    "detail_parts": [line],
                    "period_range": found_period,
                    "top": row_top,
                    "bottom": row_bottom,
                }
            elif current is not None:
                if found_period and current["period_range"] is None:
                    current["period_range"] = found_period
                if line and line != current["title"] and line not in current["detail_parts"]:
                    current["detail_parts"].append(line)
                current["bottom"] = max(current["bottom"], row_bottom)

        flush_current()

        if not entries:
            continue
        entries.sort(key=lambda item: (item[0], item[1]))
        day_label = "一二三四五六日"[day - 1] if 1 <= day <= 7 else str(day)
        output.append(f"星期{day_label}")
        for start, end, title, detail in entries:
            output.append(f"第{start}-{end}节" if end != start else f"第{start}节")
            output.append(title)
            if detail:
                output.append(detail)

    return "\n".join(output) + ("\n" if output else "")


# ---------------------------------------------------------------------------
# 列表课表（纵表头：左侧星期，右侧课程详情）
# ---------------------------------------------------------------------------

def fallback_scan_column_courses(col_boxes: list[Box]) -> list[tuple[int, int, str, str]]:
    """兜底：在列内直接扫 (N-M节)+课名，补上主流程漏掉的课。"""
    if not col_boxes:
        return []
    rows = group_rows(sorted(col_boxes, key=lambda b: (b.top, b.left)), y_tol=16)
    entries: list[tuple[int, int, str, str]] = []
    pending_title = ""
    pending_detail: list[str] = []
    pending_period: tuple[int, int] | None = None

    def flush():
        nonlocal pending_title, pending_detail, pending_period
        if pending_title and pending_period:
            start, end = pending_period
            entries.append((start, end, pending_title, join_detail_parts(pending_detail)))
        pending_title = ""
        pending_detail = []
        pending_period = None

    for row in rows:
        text = row.text
        if not text or is_junk_ui_text(text):
            continue
        found = inline_period_range(text)
        cleaned = clean_table_course_title(text)
        if found and looks_like_course_title(cleaned) and not looks_like_detail_fragment(text):
            flush()
            pending_title = cleaned
            pending_period = found
            pending_detail.append(text)
            continue
        if found:
            pending_period = found
            pending_detail.append(text)
            continue
        if looks_like_course_title(cleaned) and not looks_like_detail_fragment(text):
            if pending_title and pending_period:
                flush()
            pending_title = cleaned
            pending_detail.append(text)
            continue
        if pending_title or pending_period:
            pending_detail.append(text)
    flush()
    return entries


def rebuild_list_schedule_text(boxes: list[Box], width: int, height: int, image_path: str) -> str:
    weekday_boxes = [box for box in boxes if is_weekday_box(box) and box.top > height * 0.20]
    detected_bands = detect_vertical_weekday_bands(image_path, width, height)
    for top, bottom in detected_bands:
        if not any(abs(box.top - top) < 80 for box in weekday_boxes):
            weekday_boxes.append(Box("星期", width * 0.07, top, width * 0.14, bottom))
    weekday_boxes.sort(key=lambda item: item.top)
    if not weekday_boxes:
        return "\n".join(row.text for row in group_rows(boxes))

    unique_weekdays: list[Box] = []
    for box in weekday_boxes:
        if not unique_weekdays or abs(box.top - unique_weekdays[-1].top) > 80:
            unique_weekdays.append(box)

    period_boxes = [box for box in boxes if is_period_box(box, width)]
    period_boxes.sort(key=lambda item: item.top)
    content_boxes = [box for box in boxes if box not in weekday_boxes and not is_period_box(box, width)]
    rows = group_rows(content_boxes)
    title_rows = [row for row in rows if is_course_title_row(row, width)]

    output: list[str] = []
    for marker_index, marker in enumerate(unique_weekdays):
        explicit_day = weekday_from_text(marker.text)
        previous_day = weekday_from_text(unique_weekdays[marker_index - 1].text) if marker_index else None
        day = explicit_day or (previous_day + 1 if previous_day else marker_index + 1)
        next_marker_top = unique_weekdays[marker_index + 1].top if marker_index + 1 < len(unique_weekdays) else float("inf")
        day_start = marker.top - 180
        day_periods = [box for box in period_boxes if day_start <= box.center_y < next_marker_top]
        day_titles = [row for row in title_rows if day_start <= row.center_y < next_marker_top]
        day_periods.sort(key=lambda item: item.top)
        day_titles.sort(key=lambda row: row.center_y)
        if not day_periods and not day_titles:
            continue

        output.append(f"星期{'一二三四五六日'[day - 1] if 1 <= day <= 7 else day}")
        for period_index, period_box in enumerate(day_periods):
            next_period = day_periods[period_index + 1] if period_index + 1 < len(day_periods) else None
            parsed = period_token(period_box.text)
            if not parsed:
                continue
            start, end = parsed
            if end is None:
                next_parsed = period_token(next_period.text) if next_period else None
                if period_box.text.replace(" ", "").endswith("-") and next_period and next_period.top - period_box.bottom < 130 and next_parsed:
                    end = next_parsed[0]
                elif period_box.text.replace(" ", "").endswith("-"):
                    end = start + 1 if start < 12 else start
                else:
                    end = start
            period = f"第{start}-{end}节" if end != start else f"第{start}节"
            previous_period_y = day_periods[period_index - 1].center_y if period_index else day_start
            candidates = [row for row in day_titles if previous_period_y <= row.center_y <= period_box.center_y + 8]
            if not candidates:
                continue
            title = " ".join(row.text for row in candidates).strip()
            output.extend([period, title])

            last_title_index = day_titles.index(candidates[-1])
            next_title_y = day_titles[last_title_index + 1].center_y if last_title_index + 1 < len(day_titles) else next_marker_top
            detail_rows = [row for row in rows if period_box.center_y - 8 <= row.center_y < next_title_y and is_detail_text(row.text)]
            output.extend(row.text for row in detail_rows)

    return "\n".join(output) + ("\n" if output else "")


def ocr_schedule(image_path: str) -> str:
    boxes, width, height = load_boxes(image_path)
    if is_table_layout(boxes, width, height):
        table_text = rebuild_table_schedule_text(boxes, width, height)
        if table_text.strip():
            return table_text
    return rebuild_list_schedule_text(boxes, width, height, image_path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python scripts/ocr_schedule.py <图片路径> [输出txt路径]")
        sys.exit(1)
    image_path = sys.argv[1]
    if not os.path.exists(image_path):
        print(f"文件不存在: {image_path}")
        sys.exit(1)
    output_path = sys.argv[2] if len(sys.argv) > 2 else os.path.splitext(image_path)[0] + ".txt"
    try:
        text = ocr_schedule(image_path)
    except Exception as error:
        print(str(error))
        sys.exit(1)
    with open(output_path, "w", encoding="utf-8") as output_file:
        output_file.write(text)
    print(f"识别完成: {len(text)} 字符 -> {output_path}")
