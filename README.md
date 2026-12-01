# 晓红个人学习空间微信小程序（Xiaohong Personal Study Space MiniProgram）

> 杭州师范大学数据科学与大数据技术专业《移动项目开发》课程个人项目（`班级-学号-姓名`）

本项目采用**原生微信小程序 + FastAPI 后端 + PostgreSQL + Redis + Docker** 分离架构，面向在校大学生日常学习节奏，整合校园开场封面、番茄专注计时、待办追踪、智能课表（含 OCR 识图导入）、学习计划管理、上下文感知 AI 学习助手与近 7 天学习统计等功能，并支持 6 套主题皮肤与四类健壮性边界防护。

---

## 核心功能清单（MVP：F1–F10）

| 编号 | 模块 | 功能说明 | 主要涉及文件 / 接口 |
|---|---|---|---|
| **F1** | 校园封面 | 杭师大仓前行政楼原生 Canvas 2D 3D 模型（支持拖拽旋转、缩放、预设视角、晨光/晴昼/暮色/华灯切换及实景对照）与校园时钟 | `pages/cover/`、`components/campus-building-3d/`、`utils/campus-model-data.js` |
| **F2** | 账号鉴权 | 用户名/密码注册、登录、会话自动续检、安全登出与修改密码，登录态与个人资料缓存按用户隔离 | `pages/auth/`、`utils/auth.js`、`/api/auth/*` |
| **F3** | 番茄专注 | 25/45/60 分钟专注预设与休息切换、沉浸模式、基于时间戳的后台防漂移与失败待同步队列防重提交 | `pages/focus/`、`utils/timer.js`、`POST /api/focus/sessions` |
| **F4** | 今日待办 | 待办事项创建、勾选完成、删除确认及失败单条回滚，同步展示今日课程实时状态横幅 | `pages/focus/`、`utils/campus-day.js`、`/api/todos*` |
| **F5** | 智能课表 | 按天 / 按周双视图切换、今日高亮、杭师大作息节次预设、手动新增课程（含表单校验）与删除 | `pages/schedule/`、`utils/campus-day.js`、`/api/schedule*` |
| **F6** | 课表识图 | 支持从相册/拍照或微信聊天选取课表截图与 PDF 上传至后端 OCR 识别，支持双教师去重与行内编辑校对后批量导入 | `pages/schedule/`、`utils/api.js`、`POST /api/schedule/import` |
| **F7** | 学习计划 | 学习计划列表展示与进度条追踪、手动创建计划（自动生成结构化 Markdown）、AI 结合课表生成周期计划 | `pages/plans/`、`/api/plans`、`POST /api/plans/ai` |
| **F8** | 计划详情 | 任务清单勾选（双向同步计划文档任务状态）、新增任务、切换进行/暂停/完成状态及 `baseUpdatedAt` 409 冲突自动刷新 | `pages/plan-detail/`、`utils/markdown.js`、`/api/plans/{id}*` |
| **F9** | AI 助手 | 结合今日课程与待办上下文提问、快捷推荐提问、纯 CSS 纸飞机发送态、历史会话管理与断网自动回填重发 | `pages/ai/`、`/api/ai`、`/api/conversations*` |
| **F10** | 数据统计与设置 | 近 7 天专注柱状图、四格核心 KPI 汇总、个人资料编辑、修改密码弹窗、6 套主题切换与全页错误一键重试 | `pages/stats/`、`utils/stats.js`、`utils/theme.js`、`/api/views/statistics` |

---

## 目录结构

```text
xiaohong-personal-study-space-miniprogram/
├── backend/                     # Python 3.12 + FastAPI 后端服务
│   ├── main.py                  # RESTful 路由、鉴权、OCR、AI 代理与限流
│   ├── database.py              # SQLAlchemy / PostgreSQL 模型与初始化
│   ├── cache.py                 # Redis 缓存与会话工具
│   ├── schedule_parser.py       # 教务课表文本/表格解析器
│   ├── uploads.py               # 文件上传校验与临时处理
│   ├── scripts/ocr_schedule.py  # OCR 识图辅助脚本
│   ├── test_migration.py        # 后端接口与数据迁移测试
│   └── Dockerfile
├── miniprogram/                 # 原生微信小程序源码（WXML / WXSS / JS）
│   ├── app.js / app.json / app.wxss
│   ├── assets/                  # 6 套主题背景图、Tab 图标与校徽/校园实景
│   ├── components/              # 3D 建筑、纯 CSS 流光背景、加载骨架、主题选择器
│   ├── pages/                   # cover / auth / focus / schedule / plans / plan-detail / ai / stats
│   └── utils/                   # api (PATCH 兼容代理) / auth / timer / campus-day / stats / validate 等
├── tests/
│   └── miniprogram.test.js      # Node 内置测试框架编写的 18 项回归与边界测试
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

## 自动化测试

运行小程序纯逻辑、静态规范与四类边界自动化测试（共 18 项，无需联网与微信开发者工具 GUI）：

```bash
node --test tests/miniprogram.test.js
```

运行后端隔离迁移与接口测试（需在已启动的后端容器或配置好的 Python 环境中执行）：

```bash
docker compose exec -T backend python test_migration.py
```
