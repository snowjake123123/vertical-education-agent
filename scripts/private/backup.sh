#!/usr/bin/env bash
# 备份 PGlite 数据目录 + 数据库脚本 + 清单，输出 tgz
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="${PGLITE_DATA_DIR:-$ROOT/apps/api/.data/pglite}"
OUT_DIR="${BACKUP_DIR:-$ROOT/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$OUT_DIR/va-backup-$STAMP.tgz"

if [ ! -d "$DATA_DIR" ]; then
  echo "[backup] 数据目录不存在：$DATA_DIR" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
MANIFEST="$OUT_DIR/manifest-$STAMP.txt"
{
  echo "time=$(date -Iseconds)"
  echo "data_dir=$DATA_DIR"
  echo "git_commit=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "db_files=schema.sql,seed.sql,upgrade.sql"
  du -sh "$DATA_DIR" 2>/dev/null || true
} > "$MANIFEST"

tar -czf "$ARCHIVE" \
  -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")" \
  -C "$ROOT" db \
  -C "$OUT_DIR" "$(basename "$MANIFEST")"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$ARCHIVE" > "$ARCHIVE.sha256"
fi

echo "[backup] 完成：$ARCHIVE"
[ -f "$ARCHIVE.sha256" ] && echo "[backup] 校验：$ARCHIVE.sha256"
