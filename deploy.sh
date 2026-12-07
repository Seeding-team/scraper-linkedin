#!/usr/bin/env bash
# Wrapper tren nhanh dev: luon chuyen huong sang script deploy-dev.sh doc lap cho ban Dev ca nhan.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/deploy-dev.sh" "$@"
