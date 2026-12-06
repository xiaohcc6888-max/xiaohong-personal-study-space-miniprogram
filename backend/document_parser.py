"""轻量学习文档解析引擎：支持 .docx (Word)、.pdf (PDF)、.md、.markdown、.txt 转结构化 Markdown 文本。"""

import io
import os
import re
import zipfile

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_DOCUMENT_CHARS = 500_000
MAX_PDF_PAGES = 120
SUPPORTED_EXTENSIONS = {"md", "markdown", "txt", "docx", "pdf"}
SUPPORTED_EXT_PATTERN = re.compile(r"\.(md|markdown|txt|docx|pdf)$", re.I)


def _clean_doc_title(filename: str) -> str:
    base = os.path.basename(str(filename or "").strip())
    title = SUPPORTED_EXT_PATTERN.sub("", base).strip()
    return (title or "未命名文档")[:120]


def _detect_extension(raw: bytes, filename: str = "") -> str:
    name = os.path.basename(str(filename or "").strip())
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""

    if ext == "doc":
        if raw.startswith(b"PK\x03\x04"):
            try:
                with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                    if "word/document.xml" in zf.namelist():
                        return "docx"
            except zipfile.BadZipFile:
                pass
        raise ValueError("暂不支持旧版 .doc 格式，请在 Word/WPS 中另存为 .docx 后再导入")

    if ext in SUPPORTED_EXTENSIONS:
        return ext

    if raw.startswith(b"%PDF-"):
        return "pdf"
    if raw[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise ValueError("暂不支持旧版 .doc 格式，请在 Word/WPS 中另存为 .docx 后再导入")
    if raw.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                if "word/document.xml" in zf.namelist():
                    return "docx"
        except zipfile.BadZipFile:
            pass

    raise ValueError("不支持该文件格式，目前支持 .docx、.pdf、.md、.markdown、.txt")


def _extract_docx_markdown(raw: bytes) -> str:
    try:
        import docx
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except ImportError as exc:
        raise ValueError("服务端缺少 Word 解析组件 python-docx") from exc

    try:
        doc = docx.Document(io.BytesIO(raw))
    except Exception as exc:
        raise ValueError("Word 文档损坏或格式无效，无法解析") from exc

    blocks = []
    for child in doc.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            para = Paragraph(child, doc)
            text = re.sub(r"[ \t]+", " ", para.text or "").strip()
            if not text:
                continue
            style_name = (para.style.name if para.style else "") or ""
            heading_match = re.match(r"^(?:Heading|标题)\s*(\d+)$", style_name, re.I)
            if heading_match:
                level = max(1, min(6, int(heading_match.group(1))))
                blocks.append(f"{'#' * level} {text}")
            elif style_name.lower() == "title":
                blocks.append(f"# {text}")
            elif style_name.lower() == "subtitle":
                blocks.append(f"> {text}")
            elif "bullet" in style_name.lower() or "项目符号" in style_name:
                blocks.append(f"- {text}")
            else:
                blocks.append(text)
        elif tag == "tbl":
            table = Table(child, doc)
            rows_md = []
            max_cols = 0
            for row in table.rows:
                cells = [re.sub(r"\s+", " ", cell.text or "").strip().replace("|", "\\|") for cell in row.cells]
                if any(cells):
                    max_cols = max(max_cols, len(cells))
                    rows_md.append(cells)
            if rows_md and max_cols > 0:
                padded = [r + [""] * (max_cols - len(r)) for r in rows_md]
                header = "| " + " | ".join(padded[0]) + " |"
                sep = "| " + " | ".join("---" for _ in range(max_cols)) + " |"
                body = ["| " + " | ".join(r) + " |" for r in padded[1:]]
                blocks.append("\n".join([header, sep] + body))

    content = "\n\n".join(blocks).strip()
    if not content:
        raise ValueError("Word 文档中未检测到可提取的文字内容")
    return content


def _extract_pdf_markdown(raw: bytes) -> tuple[str, int]:
    try:
        import PyPDF2
    except ImportError as exc:
        raise ValueError("服务端缺少 PDF 解析组件 PyPDF2") from exc

    try:
        reader = PyPDF2.PdfReader(io.BytesIO(raw))
    except Exception as exc:
        raise ValueError("PDF 文件损坏或格式无效，无法解析") from exc

    if getattr(reader, "is_encrypted", False):
        decrypted = 0
        try:
            decrypted = reader.decrypt("")
        except Exception:
            decrypted = 0
        if not decrypted:
            raise ValueError("该 PDF 已加密，请先解除密码后再导入")

    total_pages = len(reader.pages)
    limit = min(total_pages, MAX_PDF_PAGES)
    page_texts = []
    for idx in range(limit):
        try:
            text = reader.pages[idx].extract_text() or ""
        except Exception:
            text = ""
        cleaned = re.sub(r"\n{3,}", "\n\n", text.replace("\r\n", "\n")).strip()
        if cleaned:
            page_texts.append((idx + 1, cleaned))

    if not page_texts:
        raise ValueError("该 PDF 未检测到可提取文本（可能是纯图片扫描件），请转为可复制文字的 PDF 或 Word 后再导入")

    if total_pages == 1 and len(page_texts) == 1:
        content = page_texts[0][1]
    else:
        sections = [f"## 第 {page_no} 页\n\n{body}" for page_no, body in page_texts]
        if total_pages > MAX_PDF_PAGES:
            sections.append(f"> 注：PDF 共 {total_pages} 页，当前已提取前 {MAX_PDF_PAGES} 页文本。")
        content = "\n\n".join(sections)

    return content.strip(), total_pages


def _decode_plain_text(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ValueError("文本编码无法识别，请另存为 UTF-8 编码后导入")


def parse_uploaded_document(raw: bytes, filename: str = "") -> dict:
    """解析上传的 Word/PDF/Markdown/TXT 文件，返回统一结构。"""
    if not raw:
        raise ValueError("上传文件为空")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ValueError("文件超过 10MB 限制")

    ext = _detect_extension(raw, filename)
    title = _clean_doc_title(filename)
    page_count = None

    if ext == "docx":
        content = _extract_docx_markdown(raw)
    elif ext == "pdf":
        content, page_count = _extract_pdf_markdown(raw)
    else:
        content = _decode_plain_text(raw).strip()
        if not content:
            raise ValueError("文档内容为空")

    truncated = False
    if len(content) > MAX_DOCUMENT_CHARS:
        content = content[:MAX_DOCUMENT_CHARS]
        truncated = True

    return {
        "title": title,
        "content": content,
        "sourceType": ext,
        "charCount": len(content),
        "pageCount": page_count,
        "truncated": truncated,
    }
