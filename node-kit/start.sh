#!/usr/bin/env bash
# 蛐蛐场计算节点 · Linux / macOS / Git Bash 启动脚本。
#
#   ./start.sh            正常跑（Ctrl+C 停止）
#   ./start.sh --once     只跑一轮就退出
#   ./start.sh --dry-run  只验证能不能连上协调器，不跑对局
#
# 第一次跑会自动生成 config.json，然后告诉你改哪个字段。
set -eu

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 没找到 node。请先装 Node 22 或更新版本：https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[错误] 需要 Node 22 或更新版本，当前是 $(node -v)。" >&2
  exit 1
fi

if [ ! -f config.json ]; then
  cp config.example.json config.json
  echo "已生成 config.json。请把 coordinator 改成协调器地址："
  echo "    \"coordinator\": \"http://127.0.0.1:8100\"   # 协调器在本机"
  echo "    \"coordinator\": \"http://1.2.3.4:8100\"     # 协调器在云服务器"
  echo
  echo "改完再跑一次 ./start.sh。也可以用编辑器打开：config.json"
  exit 0
fi

echo "蛐蛐场计算节点启动中…… Ctrl+C 停止。日志同时写入 node.log"
echo
exec node ./agent.mjs --config ./config.json "$@"
