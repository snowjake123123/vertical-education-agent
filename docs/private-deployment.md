# 私有化部署手册（B8）

本手册面向「教育业务 Agent」私有化/单机部署，覆盖环境变量、数据库迁移、备份恢复、双云容灾，以及外部生态依赖的真实状态。

## 1. 运行形态

- 单体 Node.js 20 应用：Fastify API + 静态前端（`apps/web/dist`），数据库为嵌入式 PGlite（PostgreSQL 16 WASM）。
- 默认监听 `PORT`（建议 8080），数据落盘在 `PGLITE_DATA_DIR`。
- 单实例即可运行；多副本需要共享存储或改用外部 PostgreSQL（见第 7 节）。

## 2. 环境变量清单

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `NODE_ENV` | 是 | production | 生产环境固定 `production` |
| `PORT` | 否 | 8080 | HTTP 监听端口 |
| `PUBLIC_BASE_URL` | 是 | - | 对外访问地址，用于邀约链接/二维码 |
| `CORS_ORIGIN` | 否 | - | 允许的前端来源，逗号分隔；同域部署可留空 |
| `LOG_LEVEL` | 否 | info | pino 日志级别 |
| `PGLITE_DATA_DIR` | 是 | `.data/pglite` | 数据库目录，建议绝对路径并挂载持久卷 |
| `JWT_SECRET` | 是 | - | ≥32 字符随机串，泄露需立即轮换并强制重新登录 |
| `JWT_TTL_SECONDS` | 否 | 7200 | 登录令牌有效期 |
| `DEMO_MODE` | 否 | false | 生产必须为 `false`；`true` 会在启动时写入演示数据 |
| `DEMO_ORG_CODE` | 否 | demo-edu | 演示机构编码，仅 `DEMO_MODE=true` 时使用 |
| `DIGEST_ENABLED` | 否 | false | 是否启用定时简报 |
| `DIGEST_CRON` | 否 | `0 8 * * *` | 简报执行 cron |
| `DEFAULT_TIMEZONE` | 否 | Asia/Shanghai | 定时任务时区 |
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` | 否 | rule | 留空或 `rule` 时强制规则模式，不外呼大模型 |
| `SMS_PROVIDER` / `SMS_API_KEY` / `SMS_SIGN_NAME` | 否 | 空 | 未配置时短信只登记 `simulated`，不真实下发 |
| `WECOM_*` / `WX_*` | 否 | 空 | 企微/小程序，未配置时相关能力为 `unconfigured` |
| `MEITUAN_*` / `DOUYIN_*` / `INSURANCE_*` / `COMPETITION_*` / `LIVE_*` | 否 | 空 | 生态适配器默认凭据；也可在机构内按租户配置 |

> 安全要求：`.env` 不入库、不打进镜像；`JWT_SECRET`、外部凭据使用密钥管理系统或挂载文件注入。

## 3. 安装与启动

```bash
pnpm install --frozen-lockfile
pnpm build
# 生产只装运行时依赖时，可在部署产物内执行 npm install --omit=dev

# 迁移（建表 + 幂等升级，不写演示数据）
pnpm -F @va/api exec tsx src/db/scripts.ts migrate

# 启动
pnpm -F @va/api start
```

systemd 示例（`/etc/systemd/system/va-agent.service`）：

```ini
[Unit]
Description=Education Business Agent
After=network.target

[Service]
WorkingDirectory=/opt/va/apps/api
EnvironmentFile=/etc/va-agent.env
ExecStart=/usr/bin/node --import tsx src/main.ts
Restart=always
RestartSec=5
User=va

[Install]
WantedBy=multi-user.target
```

## 4. 数据库迁移

- 迁移脚本：`db/schema.sql`（首次建表）、`db/upgrade.sql`（幂等增量，含 `schema_migration` 版本标记）。
- 命令：`scripts/private/migrate.sh`，内部执行 `tsx src/db/scripts.ts migrate`，**不会**写入演示数据。
- 升级流程：备份 → 停写（或低峰）→ 执行迁移 → 健康检查 → 恢复流量。
- 迁移失败会以非 0 退出并打印错误；回滚使用第 5 节的备份恢复。

## 5. 备份与恢复

```bash
# 备份（默认输出到 backups/，可用 BACKUP_DIR 覆盖）
scripts/private/backup.sh

# 恢复（需要先停止应用；脚本会先保留当前数据目录为 .bak-<时间戳>）
scripts/private/restore.sh backups/va-backup-20261217-120000.tgz
```

- 备份内容：`PGLITE_DATA_DIR` 数据目录 + `db/*.sql` + 备份清单（Git 提交、时间、路径）。
- 建议策略：每日全量 + 保留 14 天；跨云再同步一份到对象存储（开启服务端加密与版本控制）。
- 恢复后执行 `curl -fsS http://127.0.0.1:8080/healthz` 与关键接口冒烟。

## 6. 双云容灾（建议方案）

1. **主备双云**：主云承载读写；备云保持同版本镜像 + 空数据卷，按小时同步备份包。
2. **数据层**：PGlite 目录级快照（本手册脚本）+ 对象存储跨云复制；RPO 取决于备份频率，建议 ≤1 小时。
3. **切换**：DNS/负载均衡切流到备云 → 恢复最近备份 → 执行 `migrate` → 健康检查 → 打开流量；RTO 目标 ≤30 分钟。
4. **演练**：每季度在备云做一次恢复演练并记录 RTO/RPO；演练使用隔离域名，不接真实短信/支付。
5. **多副本注意**：PGlite 不支持多实例同时写同一目录；需要水平扩展时改为外部 PostgreSQL 并保持同一迁移文件。

## 7. 外部生态依赖现状（不伪装完成）

| 适配器 | 能力 | 未配置行为 | 配置后行为 |
|---|---|---|---|
| 美团到店 | 订单对账 | 返回 `unconfigured`，不拉取订单 | 配置已保存，同步返回 `not_implemented`，不伪造数据 |
| 抖音来客 | 订单对账 | 同上 | 同上 |
| 保险投保 | 保单登记 | 返回 `unconfigured` | 生成本地草稿，注明未向保司提交 |
| 赛事/考级 | 证书登记 | 返回 `unconfigured` | 生成本地编号证书，注明非主办方签发 |
| 直播（ClassIn/小鹅通） | 房间/回放 | 返回 `unconfigured` | 返回 `not_implemented`，不返回真实房间 |
| 短信 | 通知下发 | 仅登记 `simulated` | 仍需实现网关调用，当前不真实下发 |
| 闸机/人脸 | 到校与点名 | 硬件/算法 `unconfigured` | 提供签名回调协议，供厂商联调 |

回调协议：`POST /api/public/ecosystem/:provider/callback`，请求头 `x-ecosystem-signature = HMAC-SHA256(secret, "provider:eventId:event")`，按 `(provider, event_id)` 幂等。

## 8. 上线验收清单

- [ ] `/healthz` 返回 200
- [ ] 管理员登录、家长登录可用
- [ ] 迁移命令执行成功且未写入演示数据
- [ ] 钱包/优惠券/退费试算/点名课消/成绩单接口返回 200
- [ ] 备份脚本产出可解压归档，恢复演练通过
- [ ] `DEMO_MODE=false`，`JWT_SECRET` 已替换
- [ ] 外部适配器状态与本文第 7 节一致（无凭据即 `unconfigured`）
