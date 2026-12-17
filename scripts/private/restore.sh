#!/usr/bin/env bash
# 从备份归档恢复 PGlite 数据目录（要求应用已停止）
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "用法：restore.sh <backup.tgz>" >&2
  exit 2
fi

ARCHIVE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
[ -f "$ARCHIVE" ] || { echo "[restore] 归档不存在：$ARCHIVE" >&2; exit 1; }

if [ -f "$ARCHIVE.sha256" ] && command -v sha256sum >/dev/null 2>&1; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum -c "$(basename "$ARCHIVE").sha256") || {
    echo "[restore] 校验失败，终止恢复" >&2
    exit 1
  }
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="${PGLITE_DATA_DIR:-$ROOT/apps/api/.data/pglite}"
STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/va-restore.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

tar -xzf "$ARCHIVE" -C "$WORK"
RESTORED="$(find "$WORK" -maxdepth 2 -type d -name pglite | head -1)"
if [ -z "$RESTORED" ]; then
  echo "[restore] 归档中未找到 pglite 数据目录" >&2
  exit 1
fi

mkdir -p "$(dirname "$DATA_DIR")"
if [ -d "$DATA_DIR" ]; then
  mv "$DATA_DIR" "$DATA_DIR.bak-$STAMP"
  echo "[restore] 已保留原数据目录：$DATA_DIR.bak-$STAMP"
fi
cp -R "$RESTORED" "$DATA_DIR"

echo "[restore] 完成：$DATA_DIR"
echo "[restore] 下一步：启动应用并执行 /healthz，确认后删除 .bak-$STAMP"
