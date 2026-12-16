# 教育垂直领域对话式业务 Agent（真实可用版）

面向教育培训机构的垂直业务 Agent：**聊天是唯一主入口**。管理员、校长、招生顾问、老师、家长用自然语言完成线索、试听、跟进、分班、排课、点评、任务、报表等业务动作；结构化结果以卡片呈现，并标注写入了哪张表、几条数据、是否已审计。

本版本已从「演示级」推进到「真实可用」：

- **真实账号与多租户**：注册 / 登录（scrypt 密码哈希 + JWT）、机构数据隔离、成员与角色权限管理；一键体验保留为可选演示入口。
- **真实招生闭环**：线索录入 / 分配 / 公海认领 / 跟进、试听预约与邀约、到访反馈、试听转学员、学员建档分班、课程与排课、老师待办与点评，全部可通过聊天完成并落到数据库。
- **真实大模型 Agent**：OpenAI 兼容接口 + function calling + 多轮上下文 + 真流式（SSE）输出；无 Key 或调用失败自动降级规则模式；管理员可配置模型参数、人设与话术。
- **通知与日报**：站内通知、每日待办定时生成、可选企微群机器人 / Webhook 推送（配置后生效）。
- **审计与报表**：审计查询与 CSV 导出、日 / 周 / 月报表聚合与 CSV 导出。
- **考勤与课消**：按课次点名（到场 / 请假 / 缺席）、自动扣减课时并生成课消流水、请假自动生成待补课；剩余课时不足时拒绝扣课。
- **记账式收费与财务**：收费项目、应收账单、收款 / 退费流水、按学员 / 班级 / 时间段对账；不接在线支付。
- **电子合同与合规**：合同模板、签署记录、预收费期限（默认 ≤3 个月）与课时上限（默认 ≤60 课时）校验、到期提醒。
- **家长端 H5**：`/h5` 移动端页面，家长登录后查看孩子课表、考勤、课消、点评、通知、缴费与合同。
- **质量保障**：9 个测试文件、74 个用例全部通过（认证、租户隔离、权限越权、招生闭环、考勤课消、财务对账、合同合规、家长 H5、增长裂变、开放 API、企微、PWA、LLM function calling mock、写确认与读意图防写回归）。

---

## 1. 技术栈与目录

| 层 | 选型 |
| --- | --- |
| 工程 | pnpm workspace：`apps/api`、`apps/web`、`packages/shared` |
| 后端 | Node.js 20+、Fastify 4、@fastify/jwt、@fastify/cors、@fastify/static、Zod、pino、node-cron |
| 数据库 | PGlite（PostgreSQL 16 WASM 内核，含 `pg_trgm`），完整执行 `db/schema.sql` / `db/seed.sql` |
| 前端 | React 18、Vite 5、TypeScript、Tailwind CSS 3、TanStack Query |
| Agent | 规则意图识别 + OpenAI 兼容 Function Calling；两种模式共用同一套工具、权限闸门与审计 |

```
.
├── apps
│   ├── api
│   │   ├── src/agent        # 意图、槽位、工具、卡片、确认单、运行时、LLM provider
│   │   ├── src/modules      # auth / admin / sessions / views / leads / trials / students
│   │   │                    # tasks / push / notifications / reports / parent / demo / invite
│   │   ├── src/db           # PGlite 客户端、初始化、种子、自检脚本
│   │   └── .data/pglite     # PGlite 持久化目录（运行时生成）
│   └── web                  # React 聊天前端（登录/注册/体验、通知、设置、数据视图、家长端 H5）
├── packages/shared          # 前后端共享类型、角色、权限标签、快捷指令
└── db
    ├── schema.sql           # 全量 DDL（含排课、点评、考勤课消、账单收款、合同、通知、审计）
    └── seed.sql             # 演示机构、账号、线索、试听、学员、课时、考勤、账单、合同
```

---

## 2. 快速启动

环境要求：Node.js ≥ 20.11、pnpm ≥ 9。

```bash
# 1) 安装依赖
pnpm install

# 2) 初始化并导入演示数据（幂等：重建 schema 后重新导入）
pnpm db:reset

# 3) 构建前端（后端会静态托管 apps/web/dist）
pnpm build

# 4) 启动服务（默认 8080）
pnpm start
```

访问地址：

| 地址 | 说明 |
| --- | --- |
| http://localhost:8080/ | 前端应用（登录 / 注册 / 一键体验） |
| http://localhost:8080/h5 | 家长端 H5（移动端优先，可用家长账号直接打开） |
| http://localhost:8080/m | 老师移动端点名（PWA 可安装） |
| http://localhost:8080/offline | 断网离线点名与恢复补传 |
| http://localhost:8080/c/spring-math-trial | 招生活动落地页（演示） |

线上演示地址（FunctionWeb，公开访问）：

- 工作台：https://37pur233xac6w5mjogz.traesite.cn
- 家长端 H5：https://37pur233xac6w5mjogz.traesite.cn/h5

> 线上 PGlite 数据目录位于临时盘，实例重启会重新执行 schema + seed 恢复演示数据；本地持久化数据不受影响。
| http://localhost:8080/healthz | 存活探针 |
| http://localhost:8080/readyz | 就绪探针（数据库、模型模式、演示模式） |
| http://localhost:8080/api/... | 后端 API |

开发模式（前后端分离热更新）：

```bash
pnpm dev          # API :8080 + Vite :5173
pnpm dev:api
pnpm dev:web
```

其他脚本：

```bash
pnpm test         # API 单元 + 集成测试（74 用例）
pnpm demo:check   # 演示数据自检（不依赖前端）
```

---

## 3. 环境变量

复制 `.env.example` 为 `.env` 后按需修改。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | API 与静态站点端口 |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | 邀约链接等外部地址前缀 |
| `PGLITE_DATA_DIR` | `.data/pglite` | PGlite 数据目录（相对 `apps/api`） |
| `JWT_SECRET` | dev 值 | **上线必须替换为 32 位以上随机串** |
| `JWT_TTL_SECONDS` | `7200` | 令牌有效期 |
| `DEMO_MODE` | `true` | 是否开放一键体验与演示数据重置 |
| `DEMO_ORG_CODE` | `demo-edu` | 一键体验只读取该机构，避免真实租户进入演示入口 |
| `LLM_PROVIDER` | `rule` | `rule` 或 `openai` |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容地址 |
| `LLM_API_KEY` | 空 | 环境级 Key；为空且租户未配置时强制规则模式 |
| `LLM_MODEL` | `gpt-4o-mini` | 默认模型 |
| `LLM_TIMEOUT_MS` | `30000` | 单次模型调用超时 |
| `LLM_MAX_STEPS` | `4` | function calling 最大轮次 |
| `LLM_MAX_OUTPUT_TOKENS` | `800` | 默认最大输出 |
| `DIGEST_ENABLED` | `true` | 是否启用每日待办定时任务 |
| `DIGEST_CRON` | `0 8 * * *` | 默认每天 08:00（Asia/Shanghai） |
| `OPEN_DEMO_KEY` | 服务端演示值 | 仅服务端使用的演示 API Key，平台面板通过 `/api/admin/open-demo-check` 做自检，绝不下发浏览器；生产应替换或清空 |

### 大模型配置优先级

1. **机构设置**（管理员 → 设置 → 模型与话术）优先：`provider/baseUrl/model/temperature/maxTokens/apiKey/persona/scripts`。
2. 机构未配置 Key 时，回退环境变量 `LLM_API_KEY`。
3. 仍无 Key → 规则模式（`mode=rule`），全部业务能力可用。
4. 配了 Key 但调用失败 / 超时 → 自动降级规则模式（`mode=rule_fallback`），聊天会标注「简化模式」。

> API Key 只存服务端 `org.settings`，管理接口回显为掩码（如 `sk-****abcd`）。

---

## 4. 账号体系与演示账号

### 4.1 注册（创建新机构）

登录页 →「注册机构」：

- 机构名称、机构编码（可选，小写字母/数字/短横线）、管理员姓名、手机号、密码（≥8 位）。
- 服务端在同一事务内创建：机构（租户）→ 主校区 → 管理员用户（scrypt 密码哈希）→ `admin` 角色（scope=org）。
- 注册成功直接签发 JWT 进入工作台；新机构看不到演示机构任何数据。

### 4.2 登录

`POST /api/auth/login`：

```json
{ "phone": "13800000003", "password": "Demo123456", "orgCode": "demo-edu" }
```

- 同一手机号只属于一个机构时，`orgCode` 可省略；属于多个机构时必须填写机构编码。
- 每次请求都会从数据库重新解析角色、scope 与权限码，管理员调整权限后立即生效。
- 账号被停用后，已签发令牌的下一次请求即被拒绝。

### 4.3 演示账号

演示机构编码：`demo-edu`；**统一密码：`Demo123456`**。

| 姓名 | 手机号 | 角色 | 数据范围 |
| --- | --- | --- | --- |
| 平台管理员 | `13800000001` | 机构管理员 | 全机构 + 设置/审计 |
| 王校长 | `13800000002` | 校长 | 金水校区 |
| 张三 | `13800000003` | 招生顾问 | 本人负责线索/学员 |
| 李四 | `13800000004` | 招生顾问 | 本人负责线索/学员 |
| 陈老师 | `13800000005` | 老师 | 本人任教班级 |
| 王女士 | `13800138000` | 家长 | 本人子女 |

「一键体验」标签页仍可按角色直接进入，但只会读取 `DEMO_ORG_CODE` 指定机构，不会把真实注册机构带进演示入口。

---

## 5. 核心业务场景（均可通过聊天完成）

> 下面输入可直接粘贴到聊天框；结果卡片会显示写入表、行数与审计状态，数据视图可看到同一份真实数据。

### 场景 1｜线索录入 → 公海认领 → 跟进（招生顾问）

输入：

```text
新线索：赵小雨，13500135005，三年级
帮我认领 1 条公海线索
记录一下李朵朵的跟进：已电话沟通，明天来试听
```

结果：

- `lead` 新增 / 更新 `owner_user_id`，`lead_followup` 新增跟进记录；
- 跟进可同时更新 `next_action` / `next_follow_at`；
- 写操作写审计，卡片标注 `lead`、`lead_followup` 写入行数。

数据视图：**线索**（归属、状态、下次跟进）。

### 场景 2｜试听预约 → 邀约 → 到访 → 转学员

```text
明天上午10点给李朵朵安排试听，电话13900139001
今天有哪些试听
王小明到访了，试听很满意
把王小明转成学员，报趣味数学
```

结果：`trial` 新增/回填、`invite` 生成家长邀约链接、`student` 建档；高风险「转学员」走准备 → 确认两阶段。

### 场景 3｜学员分班 → 课程 → 排课

```text
把孙可分到趣味数学A班
新建课程：硬笔书法，价格 3600，90 分钟
给趣味数学A班明天下午4点排课，教室 A101
今天的课表
```

结果：`student.class_group_id` 更新、班级 `enrolled_count` 同步；`course` 新增；`class_schedule` 新增并做老师时间冲突校验。

### 场景 4｜老师待办 → 点评 → 家长查看

老师（陈老师）：

```text
我的课表
给王小明写点评：本周表现很好，5 分
看下王小明最近的点评
```

家长（王女士）：

```text
看下王小明最近的点评
```

结果：`student_comment` 新增（`visible_to_parent` 控制可见性），家长通知入库；家长只能看到自己孩子且 `visible_to_parent=true` 的点评。

### 场景 5｜校长经营报表与任务分派

```text
出一下本月招生报表
让张三今天跟进5条新线索
```

结果：`report_snapshot` 落库，报表数字来自 `lead/trial/student` 实时聚合；任务写入 `task`，被分派人收到站内通知与可选 Webhook。

### 场景 6｜越权拦截与审计

家长询问机构收入、顾问访问审计/设置等，服务端返回拒绝卡片，同时写入：

```sql
audit_log(decision='deny', action='report.business', reason='缺少权限 report:read')
```

数据视图 **审计** 可查询，管理员可导出 CSV。

### 场景 7｜通知与日报

- 顶栏铃铛：未读数、通知列表、单条已读 / 全部已读。
- `POST /api/digest/run` 或每日 cron：生成「今日待办」并写 `notification`（按 `dedupe_key` 去重）。
- 配置 Webhook 后，任务分派、老师点评、每日待办会额外推送文本消息。

### 场景 8｜考勤点名与课消（老师 / 校长）

```text
给今天的趣味数学A班点名，王小明到了，郑多多请假
查一下王小明剩余课时
看下待补课安排
```

结果：

- `class_attendance` 按「课次 + 学员」唯一写入到场 / 请假 / 缺席；
- 到场与缺席按 `lesson_units`（默认 1）扣减 `student_course` 剩余课时，并写 `lesson_consumption` 课消流水；
- 请假不扣课，自动生成 `makeup_lesson(status=pending)`；
- 剩余课时不足时整笔事务回滚并返回明确提示；
- 重复点名会先回滚原课消再按新状态重算，避免重复扣课。

数据视图：**考勤**、**课消**。

### 场景 9｜记账式收款与财务对账（校长 / 管理员）

```text
收到孙可学费3000元，微信转账
查一下当前欠费对账
给孙可退费1000元
```

结果：

- `payment` 写入收款 / 退费流水（金额恒为正，`direction` 表示方向）；
- 自动更新 `finance_bill.amount_paid` 与状态（未收 / 部分收款 / 已结清 / 已退费）；
- 对账卡片按学员 / 班级 / 时间段汇总应收、实收、欠费、退费，数字来自真实账单与流水；
- 退费金额不能超过该账单已收金额。

数据视图：**应收**、**收款**。

### 场景 10｜电子合同与预收费合规（校长 / 管理员）

```text
给王小明签合同，金额4800，30课时
给王小明签合同，金额4800，80课时
查一下即将到期的合同
```

结果：

- `student_contract` 写入合同与签署记录（签署人、签署时间），可关联合同模板；
- 写入前读取 `org.settings.compliance`（默认 `maxPrepayMonths=3`、`maxPrepayLessons=60`）校验预收费期限与总课时，超限直接拒绝；
- 到期提醒进入「今日待办」、站内通知与家长端提醒。

数据视图：**合同**。

### 场景 11｜家长端 H5

打开 `http://localhost:8080/h5`，用家长账号 `13800138000 / Demo123456` 登录：

- 首页：孩子信息、剩余课时、近期到场、待缴账单、合同 / 课消 / 欠费提醒；
- 课表、考勤、课消、缴费、合同、作业、沟通、成长、点评分 Tab 查看；
- 作业可在线提交，家长可留言、请假；老师回复和批改会回到家长端；
- 数据只来自 `parent_user_id = 当前登录用户` 的孩子，接口 `GET /api/parent/overview` 服务端强制过滤。

### 场景 12｜招生活动与裂变增长（校长 / 管理员）

```text
创建一个春季数学招生活动，0元试听，限额30人
给王小明生成转介绍推荐码
有哪些招生活动
```

结果：

- 生成 `campaign` 活动、独立落地页 `/c/:slug`、真实可扫二维码 `/api/public/campaigns/:slug/qr.svg`；
- 家长在落地页报名后自动创建 `lead`，记录 `campaign_id`、`channel`、`referral_code`，同手机号自动去重；
- 转介绍生成推荐码、分享链接与海报，报名自动归因 `referral(status=registered)`，奖励可结算；
- 抖音等第三方渠道通过 `POST /api/public/channel/leads` + `x-channel-token` 幂等入库；
- 外呼可记录通话时长、结果与跟进记录（`call_log`）。

### 场景 13｜经营看板与多维报表（校长 / 管理员）

打开右上角「经营」，或问：

```text
今天有什么经营预警
```

包含：本月营收、欠费、出勤率、课消率、续费率、毛利；线索 → 试听 → 到访 → 签约漏斗；渠道归因；校区横向对比；顾问业绩；班级盈利；课酬月表；7 类主动预警。

### 场景 14｜作业、教案、测评与题库（老师 / 校长）

```text
给趣味数学A班布置作业：练习册P34，后天晚上8点前提交
给王小明写一段本周课评
给王小明做12月学情测评，86分，薄弱点是分数换算
```

- 作业布置后家长端出现待提交条目，提交后老师批改并回传分数与评语；
- 教案库沉淀可复用；测评生成薄弱点报告；
- `/api/ops/exams/generate` 按知识点随机组卷并返回可打印 HTML。

### 场景 15｜收费方案、订单、退费与收据

```text
给孙可下报名订单，编程课6800，老生9折
给郑多多提交退费申请1200，原因是搬家
```

- 收费方案支持课时包 / 按期两种模式；订单记录原价、优惠、应收与账单；
- 退费走「申请 → 审批 → 退款流水」，审批为高风险两阶段；
- 收款可开具收据 / 发票申请。

### 场景 16｜多校区与两级审批

- 校区数据按 `campus_id` 隔离，经营看板按校区并列对比；
- 支持跨校区排课（郑东校区英语班）；
- 退费 / 折扣 / 转班可进入 `approval_request`，按「校区 → 集团」两级推进。

### 场景 17｜开放平台、企微与 PWA

- 开放 API：`GET /open/v1/leads|students|schedules`、`POST /open/v1/leads`，`X-API-Key` 鉴权 + 租户隔离；
- API Key 可创建 / 停用，文档 `GET /api/openapi.json`；
- Webhook 订阅 + 投递日志 + 失败重试；
- 企微自建应用配置（CorpID / AgentID / Secret），配置后可生成 OAuth 地址，演示环境提供 mock 免登；
- PWA：`/manifest.webmanifest`、Service Worker；`/m` 老师移动端点名，`/offline` 断网点名并在恢复网络后补传。

### 场景 18｜写操作预演与撤销

```text
把郑多多标记为休学
撤销刚才的学籍状态变更
```

- 撤销依赖 `ops_change_log`，支持学籍状态、调课、退费审批、活动状态回滚；
- 高风险操作先返回预演影响，确认后执行；
- 无法识别时返回当前角色可选意图列表，不直接失败。

---

## 6. 数据视图与导出

前端「数据视图」提供 17 个 Tab：

`线索 / 试听 / 学员 / 考勤 / 课消 / 应收 / 收款 / 合同 / 课程 / 排课 / 点评 / 任务 / 通知 / 报表 / 成员 / 审计 / 权限`

「经营中心」提供 6 个业务面板：

`经营总览 / 增长裂变 / 财务订单 / 教学教务 / 家校审批 / 平台开放`

- 所有视图都经过服务端权限与数据作用域过滤，不是前端隐藏。
- 审计与报表支持 CSV 导出（带 BOM，Excel 直接打开）。
- 报表支持 `period=day|week|month`，日/周/月口径：
  - 日：当天；
  - 周：本周一至周日；
  - 月：自然月。

---

## 7. 权限模型（四道闸）

1. **路由认证**：`app.authenticate` 校验 JWT，并从数据库加载账号状态、角色、scope、权限码。
2. **工具可见性**：LLM / 规则解析只能看到当前角色已授权的工具（`registry` 过滤）。
3. **执行守卫**：每个工具声明 `permission` 与 `allowedScopes`，执行前 `assertAllowed`。
4. **数据作用域**：SQL 拼接 `scopeFragment`：
   - `org` 全机构；`campus` 指定校区；
   - `own` 本人负责；`class` 本人任教班级；`self` 本人/本人子女。

新增权限点：`lead:claim`、`course:read/create`、`schedule:read/create`、`comment:read/create`、`org:manage`、`attendance:read/create`、`lesson:read`、`makeup:read/create`、`finance:read/create`、`contract:read/create`。

角色授权要点：

- 老师：本人班级点名、看课消、安排补课；
- 校长 / 管理员：全部考勤、财务、合同权限；
- 顾问：考勤 / 课消 / 财务 / 合同只读；
- 家长：本人孩子的考勤、课消、缴费、合同只读。

管理员可在「设置 → 角色权限」编辑内置角色权限矩阵（`admin` 固定全量），在「成员」中调整角色 / 数据范围 / 启停 / 重置密码。

---

## 8. LLM 工具调用链路

```
用户消息
  → 认证与租户配置解析（org.settings.llm）
  → 选择模式：openai（有 Key）或 rule
  → OpenAI 兼容 /chat/completions（stream=true, tools=...）
  → 流式 content 通过 SSE message.delta 实时下发
  → 收到 tool_calls：解析参数 → 权限/作用域守卫 → 执行工具（事务 + 审计）
  → tool 结果回填 messages → 下一轮模型总结
  → 卡片通过 SSE card 下发 → run.finished
```

- 多轮上下文：读取该会话最近 12 条消息（截断），工具结果也进入上下文。
- 工具白名单：只暴露当前角色有权限的工具；模型无法越权调用。
- 高风险工具：点名、收款/退费审批、合同创建/签署、学籍状态、调课/停课、批量分班、报名订单、退费申请、招生/奖励结算等返回 `pending`，等待用户「确认」；确认前不落业务数据。
- 读意图防写：命中「查/看/有哪些/日志/漏斗」等读动词时跳过写意图；意图不确定返回帮助卡与可选指令，不猜写。
- 失败降级：超时、非 2xx、空响应、流中断都会降级规则模式并标注。

---

## 9. API 一览

| 分类 | 方法与路径 | 说明 |
| --- | --- | --- |
| 认证 | `POST /api/auth/register` | 注册机构 + 管理员 |
| | `POST /api/auth/login` | 手机号 + 密码（+ 可选 orgCode） |
| | `POST /api/auth/demo-login` | 一键体验（仅演示机构） |
| | `GET /api/auth/demo-users` | 演示账号列表 |
| | `GET /api/me` | 当前账号、机构、权限 |
| 会话 | `GET /api/sessions` | 会话列表 |
| | `POST /api/sessions` | 新建会话 |
| | `POST /api/sessions/:id/messages` | 发送消息（SSE：delta / card / finished） |
| | `POST /api/actions/:id/confirm` | 确认高风险操作 |
| 视图 | `GET /api/views/:name` | leads/trials/students/attendance/lessons/finance_bills/payments/contracts/courses/schedules/comments/tasks/notifications/reports/members/audit/permissions |
| 家长端 | `GET /api/parent/overview` | 当前家长的孩子、课表、考勤、课消、点评、通知、缴费、合同、作业、消息、请假、成长 |
| 公开落地页 | `GET /api/public/campaigns/:slug` | 活动详情；`POST .../register` 报名自动建线索 |
| 公开签到 | `GET/POST /api/public/checkin/:studentId` | 学员二维码签到 / 签退，家长收到通知 |
| 经营看板 | `GET /api/ops/overview` | 营收、欠费、漏斗、渠道、校区、顾问、预警 |
| 教学 | `GET/POST /api/ops/homework`、`lesson-plans`、`assessments`、`exams/generate` | 作业、教案、测评、组卷 |
| 财务 | `GET/POST /api/ops/plans`、`orders`、`refunds`、`receipts` | 收费方案、订单、退费审批、收据 |
| 开放 API | `GET/POST /open/v1/leads`、`students`、`schedules`、`orders`、`lessons`、`lessons/consume` | `X-API-Key` 鉴权；订单与课消真实写表；文档 `/open/docs`、沙箱 `/open/sandbox`、OpenAPI `/api/openapi.json` |
| 渠道同步 | `POST /api/public/channel/leads` | `x-channel-token` 鉴权，同手机号自动归并 |
| Webhook | `GET/POST /api/admin/webhooks`、`POST .../:id/test`、`POST .../retry-due`、`POST /api/public/webhook-echo` | 订阅、真实 HTTP 投递、HMAC 签名、失败重试与回执 |
| 跨校区 | `GET /api/ops/campus-resources`、`POST /api/ops/schedules/:id/transfer-campus` | 全校区资源占用、跨校区调课冲突检测与家长通知 |
| 集团定价 | `GET /api/ops/plans/campus-pricing`、`POST /api/ops/plans/:id/campus-pricing` | 集团基准价 + 校区差异价 |
| 微信/集成 | `GET/PUT /api/admin/wechat`、`POST /api/ops/wechat-notify`、`POST /api/ops/integrations/:provider/sync`、`POST /api/admin/wecom/test` | 微信订阅消息模拟日志、ClassIn 沙箱同步、企微连通性测试 |
| 通知 | `GET /api/notifications` | 通知列表 + 未读数 |
| | `POST /api/notifications/:id/read` | 单条已读 |
| | `POST /api/notifications/read-all` | 全部已读 |
| 报表 | `GET /api/reports/summary?period=day\|week\|month` | 聚合指标 + 快照 |
| | `GET /api/reports/export.csv` | 报表 CSV |
| | `GET /api/audit/export.csv` | 审计 CSV |
| 管理 | `GET/POST /api/admin/members` | 成员列表 / 新增 |
| | `PATCH /api/admin/members/:id` | 角色 / scope / 状态 / 密码 |
| | `GET /api/admin/roles` | 角色 + 权限矩阵 |
| | `PATCH /api/admin/roles/:code` | 调整角色权限 |
| | `GET/PUT /api/admin/settings` | 机构设置（模型、人设、话术、Webhook） |
| 推送 | `POST /api/digest/run` | 立即生成今日待办 |
| 演示 | `GET /api/demo/state`、`POST /api/demo/reset` | 演示数据自检 / 重置 |
| 运维 | `GET /healthz`、`GET /readyz` | 存活 / 就绪 |

---

## 10. 测试与已实际验证清单

### 10.1 自动化测试

```bash
pnpm test
```

结果：**9 个测试文件、74 个用例全部通过**。

| 文件 | 覆盖点 |
| --- | --- |
| `modules/auth/auth.integration.test.ts` | scrypt 哈希/校验、密码登录、错误密码、注册机构、租户隔离、机构编码冲突、演示登录 |
| `agent/business.integration.test.ts` | 公海认领、跟进、分班、课程、排课、老师点评、家长可见性、通知、报表/审计 CSV、管理设置、成员创建、越权 403 |
| `agent/ops.integration.test.ts` | 点名扣课、请假生成补课、课时不足回滚、家长考勤/课消越权、收款与账单联动、欠费对账、退费校验、合同课时合规、合同签署、到期提醒、家长 H5 接口 |
| `agent/growth.integration.test.ts` | 落地页/二维码、报名归因与去重、渠道幂等、活动/推荐码/作业/课评/收费项目/合同模板聊天工具、经营看板、排课冲突、补课销账、订单退费收据、家长留言请假、开放 API、Webhook 重试、企微、PWA 离线点名 |
| `agent/llm.integration.test.ts` | 租户模型配置、function calling 两轮、SSE 流式增量、失败降级、无 Key 不发起网络请求 |
| `agent/rules.integration.test.ts` | 规则意图、两阶段确认、越权审计、试听/任务/报表主流程 |
| `agent/safety.integration.test.ts` | 读意图不建活动、六条张冠李戴兜底只读、家长 token 访问老师接口 403 |
| `agent/slots/normalizers.test.ts` | 中文时间、电话、年级、数量等槽位归一化 |
| `shared/scope-sql.test.ts` | 五种数据作用域 SQL 片段 |

### 10.2 本次 HTTP 端到端自测（2026-12-15，实际服务 :8080）

| 验证项 | 结果 |
| --- | --- |
| 五个角色密码登录 | 全部 200；顾问 15 项权限、管理员 25 项 |
| 公海认领（顾问） | 周糖归入张三；`lead` + `lead_followup` 写入，审计通过 |
| 跟进记录（顾问） | 李朵朵新增「已电话沟通，明天来试听」，下次跟进 12-16 10:00 |
| 学员分班（校长） | 孙可进入趣味数学 A 班，`enrolled_count` 2 → 3 |
| 新建课程（管理员） | 硬笔书法 ¥3600 / 90 分钟 |
| 排课（管理员） | 12-16 16:00–17:00，教室 A101，冲突校验通过 |
| 老师点评 | 王小明 5 分，家长端可见，写入通知 |
| 家长查看 | 仅王小明 2 条可见点评，不含其他学员 |
| 招生报表（聊天） | 12 月：线索 8、试听 4、到访率 66.7%、签约 2、首期 ¥11,600，快照落库 |
| 报表/审计 CSV | 200，`text/csv`，表头与数据正确 |
| 数据视图 12 个 | 全部 200，行数与数据库一致 |
| 每日待办 | 生成 2 个分区（今日待办 2 项、待跟进线索 2 项），通知未读 +1 |
| 管理员设置/角色 | 设置读取、模型人设保存、5 个角色矩阵读取正常 |
| 权限拦截 | 家长访问报表 403 `PERM_DENIED` |
| 注册新机构 | 成功创建机构/主校区/管理员；新机构线索 0 条 |
| 演示入口隔离 | 注册新机构后，一键体验仍只进入 `demo-edu` |
| 重复机构编码 | 409 `CONFLICT` |

### 10.3 本次 P0 增量自测（2026-12-15，实际服务 :8080）

| 验证项 | 结果 |
| --- | --- |
| 点名（校长，聊天） | 趣味数学 A 班：到场 1、请假 1，`class_attendance` 2 条、`lesson_consumption` 1 条、`makeup_lesson` 1 条，扣课 1 课时，审计 allow |
| 课消联动 | 王小明剩余课时 25 → 24，已用 5 → 6；请假学员不扣课 |
| 课时不足 | 余额 0 时点名返回「剩余课时不足」，事务回滚，无考勤写入 |
| 收款（校长，聊天） | 孙可收款 ¥3000 微信，`payment` 1 条，账单已收 3000 → 6000，状态 partial |
| 财务对账 | 应收 ¥14,000 / 实收 ¥10,800 / 欠费 ¥3,200，与账单逐条一致 |
| 合同合规 | 80 课时被拒绝（上限 60）；30 课时签署成功并写签署人 |
| 合同到期提醒 | 孙可合同（20 天后到期）出现在提醒列表与今日待办 |
| 家长 H5 | `/h5` 登录后：孩子 1 名、课表 2 节、考勤 2 条、课消 1 条、账单 1 条、合同 1 份，均为王小明 |
| 家长越权 | `finance_bills` 数据视图仅返回王小明 1 条，看不到其他学员 |
| 新增数据视图 | attendance / lessons / finance_bills / payments / contracts 均 200，数据与库一致 |

### 10.4 真实大模型验证边界（如实说明）

- 当前环境**未提供可用的 OpenAI 兼容 API Key**，因此线上 `readyz` 显示 `llm.provider=rule, enabled=false`，所有场景以规则模式完成真实验证。
- 真实模型链路已用 **mock 网络**验证：租户配置读取、`stream=true` 的 SSE 解析、流式增量回调、首轮 `tool_calls` → 工具执行 → 次轮总结、失败降级、无 Key 不发请求。
- 配置真实 Key 后即可现场验证：管理员 → 设置 → 模型与话术，选择「OpenAI 兼容」、填写 Base URL、模型名、API Key 并保存；随后聊天会走真实模型，`/readyz` 的 `llm` 字段仍显示环境默认值，但租户实际配置以机构设置为准。
- 建议用支持 function calling 的模型（如 `gpt-4o-mini` 或兼容网关的同等模型）。

### 10.5 第二批增量自测（2026-12-15，实际服务 :8080）

| 验证项 | 结果 |
| --- | --- |
| 经营看板 | 营收 ¥7,800、2 个校区、4 个漏斗阶段、7 类预警；顾问/班级盈利/课酬均有数据 |
| 招生活动 | 3 个活动，落地页 `/c/spring-math-trial` 200，二维码 SVG 200 |
| 报名归因 | 落地页报名创建线索，`campaign_id` / `channel=referral` / `referral_code` 正确，重复手机号去重 |
| 渠道同步 | 抖音渠道 `externalId` 幂等，重复同步返回 `duplicate=true` |
| 聊天增长工具 | 创建活动、推荐码、经营预警、作业、课评、收费项目、合同模板均返回 `ops_table` / `ops_alert` |
| 排课冲突 | 同老师同时段调课返回 409；正常调课写 `schedule_change`，撤销后恢复 |
| 补课销账 | 补课状态 `done`，写 `lesson_consumption(type=makeup)` |
| 作业闭环 | 布置 → 家长提交 → 老师批改 95 分 → 家长通知 |
| 家长留言/请假 | 留言可获得老师回复；请假批准后考勤写 `leave` 并生成补课 |
| 财务 | 订单 6800 优惠 680 → 应收 6120；退费审批生成退款流水；收据编号 RC 开头 |
| 开放 API | 演示 Key 读线索 8 条；新建 Key 可用，停用后 403 |
| 企微 | 配置后可生成 OAuth 地址，mock 回调签发会话 |
| PWA | `/manifest.webmanifest` 返回 `application/manifest+json`；`/m`、`/offline` 页面 200；离线点名同步 1 条 |
| 家长端 | 作业 2、消息 2、测评 1、到离校 1，均只含王小明 |
| 收费项目/合同模板 | 收费项目 3 条、合同模板 1 条，可从经营中心查看 |

### 10.6 独立复核修复后的线上复验（2026-12-15，https://37pur233xac6w5mjogz.traesite.cn）

| 复核问题 | 修复方式 | 线上证据 |
| --- | --- | --- |
| 点名未确认直接落库 | `attendance.mark` 标记 high，executor 统一返回 `confirm`；确认后才在事务内写考勤与课消 | 首轮返回 `confirm` 且无 `class_attendance` 写表；回复「确认」后卡片 `meta.tables` 出现 `class_attendance(write)` |
| 读意图误建「的招生招生活动」 | 规则打分前识别读动词并跳过写意图；`campaign.list` 增加读问句加权 | 「看一下已经创建的招生活动」前后 `campaign` 3→3，返回「招生活动与裂变看板」，0 写表 |
| 推荐码未落库 | `referral.create` 真实 insert/查询 `referral`，`meta.tables` 用真实行数 | 给孙可生成推荐码：`referral(write,1)`，响应含 `ref=` 分享链接 |
| 奖励结算无真实写表 | 新增 `referral.settle` 聊天意图并标记 high，确认后更新 `reward_status` | 「结算转介绍奖励」先返回 confirm；确认后 `referral(write,2)`，奖励状态落库 |
| 6 条指令张冠李戴 | 新增 `contract.list` 强匹配与 `parent.visibility / report.funnel / audit.list / campus.list / student.import_guide` 五个只读工具 | 六条指令分别命中合同列表/家长可见范围/招生转化漏斗/校区列表/审计日志/学员导入步骤，全部 0 写表 |
| 家长串号与越权 | 前端按 `/m`、`/h5`、主站隔离 token；`/m` 与家长端登录校验角色；后端权限闸门 | 家长调用 `/api/ops/overview`、离线点名接口均 403；`/m` 登录提示「该入口仅限老师/校长账号」；主站家长仅显示「家长端」入口 |
| 多校区与移动端偏弱 | 经营总览增加校区下拉下钻；补齐 PWA 注册、`/m` 角色门禁、按角色入口 | `/api/ops/overview` 返回 2 个校区且 `campusId` 下钻 200；`/m`、`/offline`、`/manifest.webmanifest` 可用 |

自测脚本输出：**13/13 通过**（点名两阶段、读意图、6 条兜底、推荐码、家长 403、家长 H5、多校区），另推荐码写表 `write:1`、结算 `write:2`。

---

### 10.7 第二轮复核 7 个问题与 M10/M11/M13 补齐后的线上复验（2026-12-15，最终部署 `dep_6b210d92f84b1e11c00e1b80`）

> 本轮新增自动化测试 `src/agent/platform.integration.test.ts`（10 例），全量 **10 个测试文件 / 85 例全部通过**，`pnpm build` 通过。以下均为最终部署上的实际返回。

| 复核问题 | 修复方式 | 线上证据 |
| --- | --- | --- |
| `/m` 课次日期 Invalid Date | 课次视图字段为 `startAt`，`/m` 统一用 `startAt ?? start_at` 并做非法日期兜底 | 浏览器实测课次显示 `12/14 15:00 · 金水 A101`、`12/15 15:00 · 郑东 C302`，无 Invalid Date |
| 渠道同步重复建线索 | `createLeadFromChannel` 先按 `external_id`、再按手机号归并；同手机号更新原线索渠道/外部 ID | 同手机号两次推送：`first false`、`second true merged=true`，两次 `leadId` 完全一致 |
| 推荐码文案歧义「第 0 条」 | 分别统计该学员记录数与机构总数，文案显式区分 | 「郑多多的推荐码是 RA1917E，这是该学员的第 1 条转介绍记录（本机构累计 3 条…）」，`referral(write,1)` |
| 调课意图落 help | 支持「调到/调至/改到/挪到」与「大后天」；按源日期选课次，目标时间单独解析；新增 `schedule.transfer_campus` | 「把明天的编程课调到大后天下午3点」返回 `confirm`，`toolName=schedule.reschedule`，摘要「调整课次时间到 2026/12/18 15:00」 |
| Webhook 未真实投递 | `dispatchEvent` 先落 `pending` 再 HTTP POST，回写 success/failed、签名、重试时间；启动 2 分钟重试任务 | 自检 `self://webhook-echo` 返回 `success/attempts=1`；业务事件 `referral.created`、`lead.created`、`schedule.campus_changed` 均 `success`；回执表记录 `x-va-signature`；`example.com` 订阅失败保留 `HTTP 405`/connection refused 供重试 |
| 签到 token 无入口 | `/m` 学员名单增加「签到码」按钮，弹窗展示二维码与签到链接；家长扫码自助签到 | 浏览器实测弹窗「王小明 的签到码」；接口生成二维码 SVG 3018 字节；公开签到返回 `event=arrive` |
| 报表读意图被当成业务写 | `report_snapshot` 标记 `cache_write`，卡片与审计区分缓存写/业务写 | 报表卡片 `tables=[report_snapshot(cache_write,1), lead(read), trial(read), student(read)]`，无 `write` |
| 外呼链路 | 新增 `lead.call` 意图、`call_log` 写表、线索跟进联动、经营中心外呼列表 | 「给李朵朵家长打个电话，没人接」返回 `no_answer`，`call_log(write,1)+lead(write,1)+lead_followup(write,1)` |
| M10 跨校区排课与集团定价 | 校区资源视图返回全部校区 + 跨校区教师识别；跨校区调课做老师冲突检测、变更留痕、家长通知；`plan_campus_price` 集团基准价 + 校区微调 | `campuses=[郑东0, 金水1]`；跨校区调课返回 `conflict=false` 且课次移到郑东 C302；校区价保存 `4900（基准 5200，差 -300）` |
| M11 开放生态 | 开放 API 新增订单写、课时扣减、沙箱回显；文档站 + OpenAPI 更新；Webhook 订阅/投递/重试日志；集成同步留痕 | `/open/docs`、`/open/sandbox` 200；订单 `finalAmount=4600` 同时生成应收账单；扣课后 `remaining=24`；Key scopes 含 `order:write/lesson:write`；ClassIn 返回 `mode=sandbox` 边界 |
| M13 移动端与微信三件套 | 小程序演示容器 `/mp` 复用家长端真实接口；企微配置 + 连通性测试；微信服务通知配置 + `simulated` 日志；Webhook 回执 | `/mp` 200，顶部「小程序演示容器 · 真实发布需企业 AppID」，家长登录显示王小明且无老师/管理员菜单；微信通知 `status=simulated` 并返回未真实下发边界；企微测试 `simulated` 边界 |

**第三方/资质项边界**：ClassIn 为沙箱载荷（未调用真实接口）、微信订阅消息为 `simulated` 日志、企微消息为配置+mock；均未伪装成已真实下发。

---

### 10.8 第三轮复核对账后的代码级修复与线上复验（2026-12-15，`dep_6b2110e3d9432d9a0e8682d3`）

> 本轮只修代码级问题，未触碰需要企业资质的小程序、企微真实免登、微信服务通知、第三方教学双向同步。新增 5 条自动化用例，全量 **10 个测试文件 / 89 例通过**，构建通过。

| 复核问题 | 修复 | 线上/测试证据 |
| --- | --- | --- |
| 家长重交作业仍带旧评分 92 / 旧评语 | 重交时 `score/feedback/graded_at/graded_by` 一并置空，状态回到 `submitted` | 线上提交前 `graded/92/线段图规范…`；提交后 `status=submitted, score=null, feedback=null, graded_at=null`；家长端列表同步为 `submitted` 且不再显示旧评分 |
| 家长端无微信通知边界 | 家长端“通知”区增加固定提示：站内通知实时可达；微信服务通知需企业主体小程序、模板与订阅授权，未开通不会推送 | 浏览器实测 `/h5` 通知区显示该提示，页面无 Invalid Date |
| 演示 API Key 明文在前端 | 前端全部移除 Key；`/open/docs`、`/open/sandbox` 改用 `YOUR_API_KEY` 占位；平台面板改为调用服务端 `/api/admin/open-demo-check`，Key 仅存 `OPEN_DEMO_KEY` 服务端配置 | `/open/docs`、`/open/sandbox` 均返回 200 且页面不含 Key；服务端自检返回 `keyExposed:false, via:server-side`；构建产物 `apps/web/dist` 无 Key 字符串 |
| 跨校区冲突缺自动化用例 | 跨校区调课新增目标教室占用校验；测试构造“同老师同时段”和“同教室同时段”两条冲突路径 | 全量测试通过：两条路径均返回 `409 CONFLICT`，且调课后 `campus_id/room` 未变化 |
| `/m` 与后台签到 token 是否同源 | 两处都调用 `GET /api/ops/checkin-link/:studentId` 与同一个 HMAC `checkinToken` | 新增断言：连续两次生成链接 token 完全一致；`/m` 按钮直接调用同一接口 |
| `self://webhook-echo` 易被误读为外部对接 | 投递日志增加 `transport`/`internal` 字段，前端显示“内置回执/外部外发” | 线上：`webhook.test success internal=true`、`schedule.campus_changed success internal=true`、`payment.received failed internal=false` |

**未改动（等待用户确认外部资质）**：微信小程序发布、企微真实 OAuth 免登、微信服务通知真实下发、ClassIn/抖音双向同步。页面与接口继续明确标注 `sandbox` / `simulated` / `mock`，不伪装为真实能力。

---

### 10.9 全站 UI 走查与布局根因修复（2026-12-15，`dep_6b212e463c360f147e1691e4`）

按 1440 / 1280 / 1024 / 890 / 390 / 360 六个宽度走查登录、工作台、通知、数据视图 17 Tab、设置、家长端、老师端、离线页、活动页、开放文档与小程序容器，修复 8 个布局问题，详见 [UI-AUDIT.md](UI-AUDIT.md)，截图在 `ui-audit/`。

- **P0 高度链断裂**：移动端页面 `scrollWidth=421`、header 被撑到 361px、输入框跑到视口外。根因是根容器 `h-full` 无最大高度、`main` 缺 `min-h-0`、header 文字按钮在窄屏被压成逐字换行。改为 `h-dvh + overflow-hidden + min-h-0`，`<xl` 只显示图标。
- **P1 通知浮层**：360 下 `left=-152`，且点击外部不关闭。改为移动端 `fixed left-3 right-3`、桌面锚定铃铛，`z-[60]`，补 outside pointerdown 与 Escape。
- **P1 卡片/长文本裁切**：气泡、卡片标题与内容加 `break-words`，页面不再产生横向滚动。
- **P2**：家长端 Tab 改 `min-w/nowrap` 横向滚动；活动页 ISO 日期改 `2026.12.12` 格式；开放文档表格包 `overflow-x:auto`；输入框 placeholder 缩短；Toast 上移到输入区上方。

线上复验：六个宽度 `docW` 均等于视口；360 通知浮层 `left=12/right=348`；输入框 bottom 等于视口底部；17 个数据 Tab 均在面板内、表格 `overflow-x:auto`；家长端 `/h5`、老师端 `/m`、`/offline`、活动页、`/mp` 无页面级横向溢出；全量测试 89 例与构建通过。

---

## 11. 第三轮独立复核后的口径校正（34.72 / 39，89.0%）

> 第三轮独立复核按 13 模块 × 3.0 分给出 **34.72 / 39（89.0%）**，未达 36 分。此前团队自评 37.45 / 39 高于独立复核，本版按复核方口径校正，不再按 92% 对外宣称。本轮修复的是代码级质量问题（见 10.8），不改变微信生态与第三方对接的外部资质缺口，因此分数不上调。

| 模块 | 得分 | 复核依据 | 缺口 |
| --- | --- | --- | --- |
| M1 招生获客 | 2.65 | 活动/落地页/二维码/渠道/归因/外呼均有实测 | 方案模板与海报 |
| M2 线索与试听 | 3.00 | 录入/分配/跟进/试听/转学员/去重/超时预警 | — |
| M3 学员与班级 | 2.35 | 建档/检索/分班/课程对应/标签/风险 | 状态机、批量分班、转课差价 |
| M4 排课与考勤 | 3.00 | 排课/冲突/调课/点名/课消/签到闭环 | — |
| M5 教学教务 | 2.50 | 点评、作业批改、测评、教案检索 | 题库与智能出卷 |
| M6 家校沟通 | 3.00 | 站内通知、家长端、双向消息、到校通知、请假、Webhook | — |
| M7 财务收款 | 2.50 | 方案/订单/折扣/欠费/退费/合同/对账/课酬 | 电子发票、在线支付 |
| M8 营销裂变 | 2.75 | 推荐码/归因/结算/拼团/裂变看板 | 海报/成长报告 |
| M9 数据报表 | 2.75 | 日月报/CSV/招生报表/看板/漏斗 | 定时订阅调度证据 |
| M10 多校区 | 3.00 | 隔离、跨校区排课调课、校区报表、集团价、两级审批 | — |
| M11 开放生态 | 2.75 | 开放 API 读写、Key、文档、Webhook、迁移 | 第三方教学平台真实双向 |
| M12 AI 能力 | 2.42 | 自然语言读写、确认、权限、兜底、预警 | 多轮指代、AI 相册 |
| M13 移动端/企微/小程序 | 2.05 | 响应式、`/m`、Webhook、PWA、企微 mock | 小程序、真实企微免登、微信服务通知 |

**合计：34.72 / 39（89.0%）**。

**外部条件边界（如实说明）**

- 微信小程序：当前 `/mp` 为演示容器，真实发布需企业主体 AppID 与审核。
- 企业微信免登：当前配置 + mock OAuth，真实免登需企微管理员授权。
- 微信服务通知：当前 `simulated` 日志并在家长端明确提示，真实下发需企业主体、模板与用户订阅授权。
- 第三方教学平台：当前 `sandbox` 载荷与留痕，真实双向同步需 ClassIn/抖音正式账号。
- 在线支付与电子发票：需商户号/税务服务商，当前为记账、对账与收据。

---

## 12. PGlite 与 PostgreSQL 的差异

- 本环境使用 PGlite（PostgreSQL 16 WASM 内核）运行完整 `schema.sql`，SQL 语义、约束、索引、触发器与 PostgreSQL 一致。
- 差异主要在运维层：PGlite 单进程嵌入式、无网络连接与连接池；生产可把 `db/client.ts` 替换为 `pg` 连接池，schema/seed 不需要改。
- 本机无法安装 PostgreSQL 服务端时，PGlite 可保证同等表结构与语义；事务、行锁、唯一约束、`jsonb`、`uuid`、`timestamptz` 均可用。

---

## 13. 主要实现说明

- **两阶段确认**：高风险工具先写 `agent_pending_action`，用户回复「确认」后才执行；取消则无任何业务写入。
- **SSE 消息流**：`run.started → message.delta* → card* → run.finished`；真实 LLM 模式直接转发上游流式 token，规则模式按块下发。
- **卡片元信息**：`meta.tables` 标注表名 / 行数 / 读写，`meta.audited` 与 `auditId` 标注审计结果。
- **审计 append-only**：触发器禁止 UPDATE / DELETE，越权请求也写入 deny。
- **通知去重**：`notification.dedupe_key` 唯一，重复生成日报不会刷屏。
- **Webhook 失败隔离**：推送异步执行、5 秒超时，失败只记录日志，不影响主业务事务。
- **课消一致性**：点名与扣课在同一事务；重复点名先回滚原课消再重算，余额不足整笔回滚。
- **预收费合规**：合同写入前读取机构 `settings.compliance`，期限与课时双校验，超限拒绝。
- **家长数据边界**：`/api/parent/overview` 与家长可见视图都以 `parent_user_id` 强制过滤，前端不承担鉴权。
- **落库幂等**：公开报名按手机号去重，渠道线索按 `external_id` 去重，API Key 只存 SHA-256 哈希。
- **离线优先**：老师点名名单缓存到本机，断网写入 localStorage，恢复网络调用 `/api/ops/attendance/offline-sync`，服务端复用同一套扣课事务与审计。

---

## 14. 上线前检查

- [ ] 替换 `JWT_SECRET`，关闭 `DEMO_MODE`（或限制演示机构）
- [ ] 数据库切换到托管 PostgreSQL，配置备份
- [ ] 配置 HTTPS 与 `PUBLIC_BASE_URL`
- [ ] 在管理员设置中配置真实模型 Key（如启用）
- [ ] 配置企微机器人 Webhook（如启用）
- [ ] 检查 `DIGEST_CRON` 与服务器时区
- [ ] 按当地监管要求调整 `org.settings.compliance`（预收费月数 / 课时上限）
- [ ] 跑 `pnpm test` 与 `pnpm build`
