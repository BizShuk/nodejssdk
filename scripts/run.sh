#!/usr/bin/env bash
# run.sh 建立 nodejssdk 的開發環境。library 沒有自己的設定目錄,
# setup 只安裝依賴; 可以隨時重跑。
set -euo pipefail
cd "$(dirname "$0")/.."

command -v pnpm >/dev/null || { echo "❌ 需要 pnpm: corepack enable pnpm" >&2; exit 1; }
pnpm install --frozen-lockfile

echo
echo "接下來:"
echo "  pnpm test    # node --test"
