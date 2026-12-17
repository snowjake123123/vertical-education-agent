#!/usr/bin/env bash
# 私有化数据库迁移：建表 + 幂等升级，不写入演示数据
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

echo "[migrate] 当前提交：$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "[migrate] 数据目录：${PGLITE_DATA_DIR:-$ROOT/apps/api/.data/pglite}"

pnpm -F @va/api exec tsx src/db/scripts.ts migrate

echo "[migrate] 完成。请执行 /healthz 与关键接口冒烟后再放流量。"
