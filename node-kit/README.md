# Cricket Node — 分布式计算节点 v2.1

零依赖 Node 22+ 便携计算节点：性能优先 worker 池、OS 低优先级、外来 CPU 自适应避让、离线 Outbox 补交、本地 Structural Swiss Instrument HUD、Windows 托盘/Edge 独立窗口、Linux headless/systemd。

## Windows 桌面便携版

1. 解压 ZIP 到任意目录。
2. 检查 `config.json`（机器专用 fleet 包已预烤中心地址与 preset）。
3. 双击 `start_node_ui.bat`。
4. Edge 会以独立应用窗口打开 `http://127.0.0.1:18810/ui`；托盘菜单支持打开控制台、暂停/恢复接单、立即补交、打开日志目录、退出。

首次运行也可手动复制：

```bat
copy config.example.json config.json
start_node_ui.bat
```

## Linux headless

```bash
chmod +x start-headless.sh
cp config.example.json config.json
# 编辑 coordinator / secret / name
./start-headless.sh
```

或直接：

```bash
node agent.mjs --headless --ui-port 0 \
  --coordinator http://26.146.121.209:8100 \
  --secret "$CRICKET_NODE_SECRET" \
  --preset linux-server
```

`cricket-node.service.example` 是 systemd 模板。它使用 `Nice=10`、batch CPU scheduling、自动重启；受限容器里若 `os.setPriority` 被拒，节点仍会继续运行并在体检里给出警告。

## 资源策略

- `auto`：闲时从低并发平滑回血到 `maxConcurrency`；外来 CPU、内存不足或命中避让进程时自动降载/让位。
- `half`：最多使用一半逻辑核。
- `fixed`：固定 `maxConcurrency`。
- `low` / `below_normal`：通过 `os.setPriority` 让游戏、桌面和其他脚本始终优先。

内建 preset：`i7-12500h`（10/1/0，foreign 25%）、`i5-9400`（5/1/1，28%）、`i3-9100t`（3/1/1，30%）、`linux-server`（cores-1）。

## 离线补交

中心不可达时，在飞对局不会丢弃。完成结果以 `tmp -> rename` 原子写入 `outbox/<taskId>.json`；恢复后先批量 `POST /api/nodes/results/batch`（每批 ≤10 且 ≤16 MB），旧中心不支持批量时自动逐条 `/api/nodes/result`。只有中心明确 `ok` / `duplicate` / `ignored` 才删除本地文件。

## CLI

```text
--config FILE --coordinator URL --secret SECRET --name NAME
--preset auto|i7-12500h|i5-9400|i3-9100t|linux-server
--mode auto|half|fixed --priority low|below_normal|normal --concurrency N
--tracks duel-standard,duel-supply,ffa,tank-brawl,maze-duel,maze-ffa
--ui --ui-port 18810 --headless --once --dry-run --verbose
```

## 支持赛道

`duel-standard`、`duel-supply`、`ffa`、`tank-brawl`、`maze-duel`、`maze-ffa`。引擎在 `engines/` 内并由 `engines-manifest.json` 记录 SHA-256；便携包运行时不依赖主仓。FFA 分布式规则版本固定为 `cricket-arena/ffa-standard-1.0.0`，与中心 `tools/ffa-arena.cjs` 对齐。

## 信任边界

`lib/direct-match.mjs` 是**可信 bot 高速执行器 + 超时看门狗**，不是恶意代码安全沙箱。它面向中心已收录、操作者信任的 bot；`new Function`、sha256 校验和标识符检查服务于性能与防误用，不能替代真正的 VM/容器隔离。不要用它执行公众匿名上传的不可信代码。
