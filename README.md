# 晓红个人学习空间微信小程序（Xiaohong Personal Study Space MiniProgram）

> 杭州师范大学数据科学与大数据技术专业《移动项目开发》课程个人项目（24级）

<p>
  <img src="https://img.shields.io/badge/%E5%BE%AE%E4%BF%A1%E5%B0%8F%E7%A8%8B%E5%BA%8F-%E5%8E%9F%E7%94%9F%E5%BC%80%E5%8F%91%20(8%20Pages)-07C160?style=flat-square&logo=wechat&logoColor=white" alt="原生微信小程序" />
  <img src="https://img.shields.io/badge/Backend-FastAPI%20%2B%20PostgreSQL%20%2B%20Redis-009688?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI + PostgreSQL + Redis" />
  <img src="https://img.shields.io/badge/Deploy-Docker%20Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" />
  <img src="https://img.shields.io/badge/%E8%87%AA%E5%8A%A8%E5%8C%96%E6%B5%8B%E8%AF%95-%E5%89%8D%E7%AB%AF%2020%20%2B%20%E5%90%8E%E7%AB%AF%2035%20%E9%80%9A%E8%BF%87-2EA043?style=flat-square&logo=node.js&logoColor=white" alt="自动化测试 前端 20 + 后端 35 通过" />
  <img src="https://img.shields.io/badge/%E5%AE%89%E5%85%A8%E9%9A%94%E7%A6%BB-API%20Key%20%E4%BB%85%E5%90%8E%E7%AB%AF%E6%89%98%E7%AE%A1-1F6FEB?style=flat-square" alt="API Key 仅后端托管" />
</p>

本项目面向在校大学生日常学习节奏，采用 **原生微信小程序 + FastAPI 后端 + PostgreSQL + Redis + Docker** 前后端分离架构，整合 **杭师大仓前行政楼 Canvas 2D 3D 校园封面**、**5–240 分钟自定义与沉浸番茄专注（支持绑定目标任务并在结束后一键勾选）**、**今日待办追踪**、**智能课表（编辑 / OCR 识图 / 手机系统日历 16 周循环提醒）**、**学习计划与任务双向联动**、**受控 10 工具防幻觉 AI 学习智能体（含操作回执直达、Word/PDF 导入分析、阅读器与操作审计日志）** 以及 **近 7 天学习统计（连续打卡 Streak + AI 本周复盘 + 微信原生分享）**。

---

## 真机实拍界面展示（iOS 微信真机实测）

### 1. 校园 3D 封面、鉴权与专注工作台

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/01-cover-day.jpg" width="300" alt="校园封面 · 晴昼 3D" /></td>
    <td align="center"><img src="docs/screenshots/02-cover-night.jpg" width="300" alt="校园封面 · 华灯静夜" /></td>
  </tr>
  <tr>
    <td align="center"><sub>① 仓前行政楼 3D 封面（晴昼朗朗）</sub></td>
    <td align="center"><sub>② 3D 校园夜景（华灯静夜与星空灯带）</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/03-login.jpg" width="300" alt="账号登录与注册" /></td>
    <td align="center"><img src="docs/screenshots/04-focus-home.jpg" width="300" alt="今日专注与上课提示" /></td>
  </tr>
  <tr>
    <td align="center"><sub>③ 账号鉴权与登录注册</sub></td>
    <td align="center"><sub>④ 今日专注工作台与实时课程横幅</sub></td>
  </tr>
</table>

### 2. 沉浸专注、智能课表 OCR 与系统日历提醒

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/05-focus-immersive.jpg" width="300" alt="沉浸番茄专注" /></td>
    <td align="center"><img src="docs/screenshots/06-schedule-day.jpg" width="300" alt="按天课表视图" /></td>
  </tr>
  <tr>
    <td align="center"><sub>⑤ 沉浸模式番茄钟计时</sub></td>
    <td align="center"><sub>⑥ 按天课表与一键设提醒</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/07-schedule-ocr.jpg" width="300" alt="课表 OCR 识图导入" /></td>
    <td align="center"><img src="docs/screenshots/08-calendar-reminder.jpg" width="300" alt="iOS 系统日历每周提醒" /></td>
  </tr>
  <tr>
    <td align="center"><sub>⑦ 教务课表识图 / PDF 导入（OCR）</sub></td>
    <td align="center"><sub>⑧ 手机系统日历 16 周每周循环提醒</sub></td>
  </tr>
</table>

### 3. AI 计划生成、任务详情、上下文助教与学习统计

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/09-plan-ai.jpg" width="300" alt="AI 智能生成学习计划" /></td>
    <td align="center"><img src="docs/screenshots/10-plan-detail.jpg" width="300" alt="学习计划详情与任务清单" /></td>
  </tr>
  <tr>
    <td align="center"><sub>⑨ AI 结合课表自动生成周期计划</sub></td>
    <td align="center"><sub>⑩ 任务清单按周/星期排序与进度联动</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/11-ai-chat.jpg" width="300" alt="AI 学习助手上下文回复" /></td>
    <td align="center"><img src="docs/screenshots/12-stats.jpg" width="300" alt="学习统计 KPI 与趋势" /></td>
  </tr>
  <tr>
    <td align="center"><sub>⑪ 感知今日课表与计划的 AI 学习助教</sub></td>
    <td align="center"><sub>⑫ 四格核心 KPI 与近 7 天专注趋势</sub></td>
  </tr>
</table>

> 注：以上基础页面均基于 iOS 微信真机实测截取；为保护个人隐私，课表截图中真实任课教师姓名已作局部脱敏模糊处理。

---

## 系统架构

```mermaid
flowchart LR
  MP["原生微信小程序 (8 页面)<br/>Canvas 2D 3D · 5–240分沉浸专注<br/>Word/PDF 直传 · AI 回执直达 · 日历提醒"]
  API["FastAPI 后端容器 (Python 3.12)<br/>鉴权 · RapidOCR 课表解析 · document_parser<br/>agent_tools (10 工具防幻觉) · 限流"]
  PG[("PostgreSQL 16<br/>课表 / 计划 / 专注 / 文档 / 对话 / AgentDecision 审计")]
  RD[("Redis 7<br/>会话与响应缓存")]
  LLM["外部大模型 API<br/>(AI_API_KEY 仅存于后端 .env)"]

  MP -->|"HTTPS / REST + Multipart<br/>(PATCH 自动映射为 POST 覆盖头)"| API
  API --> PG
  API --> RD
  API -->|"Function Tool Calling / 兼容协议"| LLM
```

---

## 核心功能清单（F1–F10）

| 编号 | 模块 | 功能说明 | 主要涉及文件 / 接口 |
|---|---|---|---|
| **F1** | 校园封面 | 杭师大仓前行政楼原生 Canvas 2D 3D 模型（支持拖拽旋转、缩放、预设视角、晨光/晴昼/暮色/华灯切换及实景对照）、校园时钟与微信原生分享 | `pages/cover/`、`components/campus-building-3d/`、`utils/campus-model-data.js` |
| **F2** | 账号鉴权 | 用户名/密码注册、登录、`scrypt` 加盐哈希、Opaque Session Token 双端鉴权、安全登出与修改密码，账号切换自动隔离本地缓存 | `pages/auth/`、`utils/auth.js`、`/api/auth/*` |
| **F3** | 番茄专注与任务关联 | `25/45/60` 分钟预设与 **5–240 分钟考试级自定义时长**，点击「开始专注」自动进入全屏沉浸态；支持绑定**今日待办 / 计划任务**作为专注目标并在结束后弹窗一键勾选完成；时间戳防漂移与失败待同步队列防重提交 | `pages/focus/`、`utils/timer.js`、`POST /api/focus/sessions` |
| **F4** | 今日待办 | 待办事项创建、勾选完成、删除确认及失败单条回滚，同步展示今日课程实时状态横幅与设提醒入口 | `pages/focus/`、`utils/campus-day.js`、`/api/todos*` |
| **F5** | 智能课表与编辑 | 按天 / 按周双视图切换、课前 20 分钟高亮倒计时、杭师大作息节次预设、课程**新增 / 编辑修改 / 删除**，以及手机系统日历 16 周每周循环提醒（课前 15 分钟闹钟） | `pages/schedule/`、`utils/campus-day.js`、`utils/reminder.js`、`GET/POST/PATCH/DELETE /api/schedule*` |
| **F6** | 课表识图 | 支持从相册/拍照或微信聊天选取课表截图与 PDF 上传至后端 OCR 识别，支持双教师去重与行内编辑校对后批量导入 | `pages/schedule/`、`utils/api.js`、`POST /api/schedule/import` |
| **F7** | 学习计划与学习文档（双段切换） | 顶部「**学习计划 \| 学习文档**」双段滑块直达；计划支持列表/进度条、手动创建与 AI 结合课表排期；文档支持标题检索、微信聊天直传 **Word (`.docx`) / PDF / MD / TXT** 解析、新建/编辑 Markdown 笔记（含快捷标记与 `baseUpdatedAt` 防冲突）、全文阅读复制、删除及一键「问 AI」挂载跳转 | `pages/plans/`、`utils/markdown.js`、`/api/plans*`、`/api/documents*` |
| **F8** | 计划详情 | 任务清单自动解析周次/星期并按时间顺序展示、勾选双向同步计划文档、新增任务、切换进行/暂停/完成状态及 `baseUpdatedAt` 409 冲突自动刷新 | `pages/plan-detail/`、`utils/stats.js`、`utils/markdown.js`、`/api/plans/{id}*` |
| **F9** | 受控 AI 智能体与文档分析 | 基于 FastAPI 受控 Tool Calling，支持 **10 类白名单工具**（`create_plan` / `add_plan_task` / `update_plan_task` / `toggle_plan_task` / `add_todo` / `update_todo` / `toggle_todo` / `add_course` / `prepare_focus` / `read_document`）+ 禁止自动删除护栏 + **防幻觉自动纠偏重试**；气泡顶部输出**可点击直达回执卡片**；支持对接文档库一键挂载分析与「**AI 操作审计抽屉**」（统计总操作/已执行/已拦截并支持筛选溯源） | `pages/ai/`、`utils/agent-actions.js`、`backend/agent_tools.py`、`backend/document_parser.py`、`/api/ai`、`/api/documents*`、`/api/agent/decisions` |
| **F10** | 数据统计、周报与原生分享 | 近 7 天专注柱状图、**连续专注打卡天数（Streak）**、近 7 天活跃天数、一键「**生成本周复盘**」跳转 AI 助手、四格核心 KPI 汇总（支持直达文档管理与审计日志）、个人资料编辑、修改密码弹窗、6 套主题切换与 `onShareAppMessage` 微信原生分享 | `pages/stats/`、`utils/stats.js`、`utils/theme.js`、`/api/views/statistics` |

---

## 工程亮点与健壮性保障

- **四类交互与网络边界防护**：通过 [validate.js](miniprogram/utils/validate.js) 统一空值/控制字符/长度/数值区间校验；全数据页支持内联错误重试与 15s 超时保护；表单/操作统一加装同步防重提交锁；计划与文档编辑基于 `baseUpdatedAt` 拦截 409 并发冲突。
- **防幻觉受控智能体架构**：「大脑 + 眼睛 + 双手 + 安全护栏 + 审计表」闭环——[agent_tools.py](backend/agent_tools.py) 强制绑定当前登录 `userId` 并拦截任何删除行为；[main.py](backend/main.py) 校验模型回复是否未调工具却口头假声称写入成功并自动纠偏重试；所有调用与拦截落库 `AgentDecision` 并在前后端可视化审计。
- **轻量级 Word / PDF 解析管线**：[document_parser.py](backend/document_parser.py) 复用 `python-docx` 与 `PyPDF2` 内存流解析（含文件头魔数兜底与加密/扫描件/编码错误明确提示），保留段落与表格 Markdown 结构，在轻量容器中稳定运行。
- **360° 五槽位 3D 射线–AABB 遮挡**：[campus-building-3d.js](miniprogram/components/campus-building-3d/campus-building-3d.js) 按建筑 4 大体量 + 逐层自底向上绘制，并以射线与体量 XZ 包围盒相交计算树木、路灯、花坛的穿插渲染顺序，消除多角度旋转透视穿模。
- **轻量化原生主包（< 1.8 MB）与凭据隔离**：坚持零 `<web-view>`、零 `<svg>`、纯 CSS 微动效与 `prefers-reduced-motion` 支持，真机展示图独立存放在主包外的 `docs/screenshots/`；所有 `AI_API_KEY` 与数据库口令仅保留在后端 `.env`。

---

## 目录结构

```text
xiaohong-personal-study-space-miniprogram/
├── backend/                     # Python 3.12 + FastAPI 后端服务
│   ├── main.py                  # RESTful 路由、鉴权、OCR、AI 智能体防幻觉编排与限流
│   ├── agent_tools.py           # 受控学习智能体 10 类白名单工具、防幻觉校验与安全护栏
│   ├── document_parser.py       # Word (.docx) / PDF (.pdf) / MD / TXT 轻量解析引擎
│   ├── database.py              # SQLAlchemy / PostgreSQL 模型与初始化
│   ├── cache.py                 # Redis 缓存与会话工具
│   ├── schedule_parser.py       # 教务课表文本/表格解析器
│   ├── uploads.py               # 文件上传校验与临时处理
│   ├── scripts/ocr_schedule.py  # OCR 识图辅助脚本
│   ├── test_migration.py        # 后端 35 项接口、文档解析、智能体、并发与迁移测试
│   └── Dockerfile
├── miniprogram/                 # 原生微信小程序源码（WXML / WXSS / JS）
│   ├── app.js / app.json / app.wxss
│   ├── assets/                  # 6 套主题背景图、Tab 图标与校徽/校园实景
│   ├── components/              # 3D 建筑、纯 CSS 流光背景、加载骨架、主题选择器
│   ├── pages/                   # cover / auth / focus / schedule / plans / plan-detail / ai / stats
│   └── utils/                   # api / auth / timer / campus-day / reminder / agent-actions / stats / validate 等
├── docs/
│   └── screenshots/             # 12 张真机界面截图（位于主包外，不占用小程序体积）
├── tests/
│   └── miniprogram.test.js      # Node 内置测试框架编写的 20 项回归与边界测试
├── compose.yaml                 # PostgreSQL + Redis + FastAPI Docker 编排配置
├── .env.example                 # 环境变量示例模板（不含任何真实密钥）
└── project.config.json          # 微信开发者工具项目配置
```

---

## 本地启动与联调

### 1. 启动后端服务（Docker）

```bash
cp .env.example .env
# 在 .env 中设置 POSTGRES_PASSWORD；如需 AI 功能可补充 AI_API_KEY
docker compose up -d --build
```

验证服务健康状态：

```bash
curl http://127.0.0.1:8000/api/health
```

> 说明：所有大模型密钥（`AI_API_KEY`）仅保存在后端 `.env` 环境变量中，前端小程序代码不包含任何 API Key。

### 2. 打开微信小程序

1. 使用**微信开发者工具**导入项目根目录（`project.config.json` 已指向 `miniprogram/`）。
2. 如在本地 `127.0.0.1:8000` 或测试环境 HTTP 地址联调，可在微信开发者工具右上角「详情 → 本地设置」中勾选「不校验合法域名」，并在小程序端 [config.js](miniprogram/utils/config.js) 或本地存储中配置后端基址。
3. 真机调试若接入正式域名，需使用已备案 HTTPS 服务并在微信公众平台配置 `request` / `uploadFile` 合法域名白名单。

---

## 自动化测试（共 55 项）

### 1. 小程序端回归与边界测试（20 项）

覆盖结构校验、PATCH 兼容代理、账号隔离、5–240 分钟番茄钟状态机、任务绑定、课表编辑与解析、手机系统日历提醒、AI 智能体动作回执解码、Word/PDF 上传绑定与审计抽屉、连续打卡与 AI 周报、原生分享、3D 遮挡与四类边界防护（无需联网与微信开发者工具 GUI）：

```bash
node --test tests/miniprogram.test.js
```

### 2. 后端隔离契约与迁移测试（35 项）

本地可直接执行（自动创建临时 SQLite 数据库，绝不触碰生产库；仅 1 项 Redis 容器专项校验自动跳过）：

```bash
python backend/test_migration.py
```

或在已启动的 Docker Compose 环境中执行全量校验（含真实 Redis 缓存隔离与共享限流测试，**35/35 全量通过**）：

```bash
docker compose exec -T backend python test_migration.py
```
