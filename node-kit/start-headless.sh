#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22+ is required" >&2
  exit 1
fi
node -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" || {
  echo "[ERROR] Node 22+ is required: $(node -v)" >&2
  exit 1
}

if [ ! -f config.json ]; then
  cp config.example.json config.json
  echo "[OK] created config.json; edit coordinator/secret if needed"
fi

exec node agent.mjs --headless --ui-port 0 ${CRICKET_NODE_ARGS:-}
