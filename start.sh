#!/usr/bin/env bash
# Start the local FZU seat helper server.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x ".venv/bin/python" ]; then
  echo "缺少虚拟环境。请先运行："
  echo "  python3 -m venv .venv"
  echo "  .venv/bin/pip install -r requirements.txt"
  exit 1
fi

exec .venv/bin/python -u login_server.py
