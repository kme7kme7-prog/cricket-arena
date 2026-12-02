# Cricket Arena 分布式自动排位与计算节点架构规范（v2.1）

> 本文档是中心调度器、高速执行池、自适应算力节流器、便携节点桌面端（Edge 独立应用窗口）与 Linux 无头节点的**统一架构契约**。
>
> **硬隔离红线**：当前有另一路任务正在修改 `web/**` 前端页面。**本方案严禁新建、修改或删除 `web/**` 下的任何文件**；所有工作严格收敛在后端调度（`tools/nodes.cjs`、`tools/arena.cjs`、`games/maze-tanks/platform/arena.cjs`）、独立中心控制台（`tools/cluster-console.html` + `/_cluster/`）与独立便携节点包（`node-kit/**`、`tools/pack-node-kit.mjs`）内。

---

## 1. 实机 Radmin VPN 拓扑与硬件算力规划

```
              ┌──────────────────────────────────────────────────┐
              │ 中心机（本机 Windows · Radmin 26.146.121.209）    │
              │ tools/arena.cjs (HOST=0.0.0.0:8100)              │
              │ ├── tools/nodes.cjs (6赛道自动排位 + 租约 + 补交) │
              │ ├── artifacts/arena/{matches,maze,nodes}         │
              │ └── tools/cluster-console.html (/_cluster/ 总控)  │
              └────────────────────────┬─────────────────────────┘
                                       │ Radmin VPN (26.x.x.x) · HTTP Keep-Alive + Secret
          ┌────────────────────────────┼────────────────────────────┐
          ▼                            ▼                            ▼
┌─────────────────────┐      ┌─────────────────────┐      ┌─────────────────────┐
│ 26.55.86.241        │      │ 26.192.211.46       │      │ 26.55.57.47         │
│ i7-12500H 笔记本     │      │ i5-9400 笔记本       │      │ i3-9100T 小主机      │
│ 12C/16T (4P+8E)     │      │ 6C/6T               │      │ 4C/4T (35W)         │
│ 定时挂机游戏脚本     │      │ 随机轻/中负载        │      │ 低功耗常驻算力       │
│ priority: low       │      │ priority: below_norm│      │ priority: below_norm│
│ auto: 1..10 (让位0) │      │ auto: 1..5 (让位1)  │      │ auto: 1..3 (让位1)  │
└─────────────────────┘      └─────────────────────┘      └─────────────────────┘
                                       +
                         未来任意 Linux 服务器 (--headless / systemd)
```

### 核心策略：为什么是「OS 低优先级 + 外来负载感知动态缩容」？
单纯"写死吃一半"会在深夜空载时白白浪费 50% 算力；单纯"写死吃满"又会在 i7 笔记本定时启动挂机游戏时争抢内存带宽和调度片。
因此采用**双层联合策略**：
1. **底层 OS 进程降权（硬保障零卡顿）**：
   - 节点启动时对主进程与所有 Match Worker 线程调用 `os.setPriority(0, PRIORITY_BELOW_NORMAL)`（或 `PRIORITY_LOW`，对应 Windows `Idle / BelowNormal`、Linux `nice +19 / +10`）；
   - Windows/Linux 内核调度器保证前台游戏、挂机脚本、桌面操作随时绝对抢占 CPU。
2. **上层自适应算力节流器（`node-kit/lib/governor.mjs`，感知外来负载自动让位/回血）**：
   - 每秒区分计算：
     - `totalCpuPct`（全机 CPU 利用率，由 `os.cpus()` 差分）
     - `selfCpuPct`（本节点进程树含全部 worker_threads 的 CPU 占比，由 `process.cpuUsage()` 差分 ÷ `(elapsedUs * logicalCores)`）
     - `foreignCpuPct = max(0, totalCpuPct - selfCpuPct)`（**其他程序/游戏实际吃掉的 CPU**！）
     - `memFreePct`（系统剩余内存比例）
     - 可选 `yieldProcesses` 进程黑名单（如挂机游戏进程名，每 10 秒轻量异步扫描，不阻塞主循环）
     - 可选 `quietHours` 固定静默时段表（如 `[{ start: "20:00", end: "23:00", maxConcurrency: 2 }]`）
   - **动态缩放规则（带滞回防抖）**：
     - **全让位（游戏命中 / 严重外来负载 / 低内存）**：命中 `yieldProcesses` 或 `memFreePct < 10%` → 目标并发立即降至 `yieldConcurrency`（i7 默认 `0` 即自动退让暂停领单；在飞对局自然跑完，不粗暴强杀）；
     - **部分让位（中等外来负载）**：连续 2 次采样 `foreignCpuPct >= foreignHighPct`（默认 25%）或 `totalCpuPct >= targetCpuHigh`（默认 86%）→ 目标并发每次 `-1`（或按剩余可用核预算直接下调），最低不低于 `minConcurrency`（或当 `foreignCpuPct >= foreignSeverePct` 如 45% 时降至 `yieldConcurrency`）；
     - **闲时自动吃满（平滑回血）**：当无命中游戏进程、不在 `quietHours` 限制内、且连续 `recoveryCooldownSec`（默认 20s）满足 `foreignCpuPct <= foreignResumePct`（默认 15%）且 `totalCpuPct <= targetCpuLow`（默认 72%）且 `memFreePct >= 18%` → 每 12 秒平滑 `+1`，直至 `maxConcurrency`！
   - **三档模式可在 UI / 配置一键切换**：
     - `auto`（默认推荐）：OS 低优先级 + 闲时自动吃到 `maxConcurrency`，外来负载/游戏自动让位；
     - `half`（半载保守）：锁定 `ceil(cores / 2)` 上限 + 低优先级；
     - `fixed`（手动固定）：严格按用户设定的固定 `concurrency` 跑 + 可选优先级。

### 三台实机预设参数（内建在 `tools/pack-node-kit.mjs` 与节点 UI 预设下拉）
| 预设名 | 对应设备 | 默认优先级 | 模式 | `maxConcurrency` | `minConcurrency` | `yieldConcurrency` | `foreignHighPct` | 说明 |
|---|---|---|---|---:|---:|---:|---:|---|
| `i7-12500h` | `26.55.86.241` (12C/16T) | `low` | `auto` | `10` | `1` | `0` | `25` | 闲时吃满 10 路，游戏启动自动退让到 0 路，关游戏 20s 后平滑回满 |
| `i5-9400` | `26.192.211.46` (6C/6T) | `below_normal` | `auto` | `5` | `1` | `1` | `28` | 留 1 核保系统流畅，有外部负载退至 1 路 |
| `i3-9100t` | `26.55.57.47` (4C/4T) | `below_normal` | `auto` | `3` | `1` | `1` | `30` | 35W 小主机稳态 3 路，控温不卡 Radmin 心跳 |
| `linux-server` | 未来 Linux 无头节点 | `below_normal` | `auto` | `max(1, cores-1)` | `1` | `1` | `35` | 自动按宿主机核数自适应 |

---

## 2. 故障隔离与离线补交机制

1. **单节点掉线零影响**：中心按租约（`LEASE_MS = 180000`）管理在飞任务；节点心跳每 3s 续租；任一节点断网/关机，租约到期后中心自动把任务退回 `queued` 派给其他节点，其余节点零感知。
2. **主服务器掉线/重启，算力节点优雅待命 + 恢复一次性补交**：
   - 节点在飞对局**绝不因主服掉线而丢弃**：算完后原子写入本地磁盘 `outbox/<taskId>.json`（`tmp -> rename`），保存完整 `result` + `taskMeta`；
   - 节点切换为 `STANDBY` 待命状态，停止领新单，按 `2s -> 4s -> 8s -> 15s` 退避探测中心；
   - 节点进程重启后也会自动扫描本地 `outbox/`；
   - 主服恢复上线后，节点进入 `FLUSHING` 状态，**一次性按批补交 `outbox/` 中全部积压对局**（`POST /api/nodes/results/batch`，每批 ≤ 10 条且 ≤ 16 MB；若旧中心不支持批量接口自动回退逐条 `POST /api/nodes/result`）；
   - **中心端宽容幂等接收**：中心持久化已结算去重表 `artifacts/arena/nodes/settled.json`（保留最近 50,000 条 `taskId -> { matchId, nodeId, track, at }`）：
     - 若 `settled[taskId]` 已存在 → 返回 `{ ok: true, duplicate: true, matchId }`，节点安全删除本地 `outbox` 文件；
     - 若 `settled[taskId]` 不存在 → **哪怕租约已过期、任务已被标超时、或中心重启导致旧任务被滚动淘汰**，只要 `ok === true` 且结果与随附 `taskMeta` 通过赛道校验，一律落库计分并写入 `settled[taskId]`，返回 `{ ok: true, duplicate: false, lateAccepted: true, taskId, matchId }`！

---

## 3. 全赛道定义与统一契约

| `track` | `game` | `mode` | 席位数 | 核心参数 | 存储目标 | 校验与格式 |
|---|---|---|---:|---|---|---|
| `duel-standard` | `generals` | `standard` | 2 | `maxTurns: 1200`, `seed` | `store` (`matches.json`) | 同既有 `validateDuelResult` |
| `duel-supply` | `generals` | `supply` | 2 | `maxTurns: 1200`, `seed` | `store` (`matches.json`) | 同既有 `validateDuelResult` |
| `ffa` | `generals` | `ffa` | 4 | `maxTurns: 600`, `seed`, `rotation` | `store` (`matches.json`) | 同既有 `validateFfaResult` |
| `tank-brawl` | `tanks` | `brawl` | 4 | `maxTurns: 600`, `seed`, `rotation` | `store` (`matches.json`) | 同 `games/tanks/match.cjs` `playBrawl()` 返回结构（含稀疏 `frames`） |
| `maze-duel` | `maze` | `duel` | 2 | `rounds: 7`, `seed` | `mazeArena` (`maze-matches.json`) | `{ result, replay }`（同 `games/maze-tanks/platform/worker.mjs`） |
| `maze-ffa` | `maze` | `ffa` | 4 | `rounds: 7`, `seed`, `rotation` | `mazeArena` (`maze-matches.json`) | `{ result, replay }`（同 `games/maze-tanks/platform/worker.mjs`） |

> 向下兼容：`NODE_TRACKS=standard,supply,ffa` 自动映射为 `duel-standard,duel-supply,ffa`。

### 3.1 任务下发对象（Task Payload）
```json
{
  "taskId": "t1a-tank-brawl-42",
  "track": "tank-brawl",
  "game": "tanks",
  "mode": "brawl",
  "seed": 12011,
  "maxTurns": 600,
  "rounds": 7,
  "rotation": 3,
  "seats": ["botA", "botB", "botC", "botD"],
  "seatNames": ["Bot A", "Bot B", "Bot C", "Bot D"],
  "leaseMs": 180000,
  "sources": [
    { "id": "botA", "name": "Bot A", "api": "native|show1|modern|tank|maze", "sha256": "...", "bytes": 1234, "code": "..." }
  ],
  "taskMeta": {
    "taskId": "t1a-tank-brawl-42",
    "track": "tank-brawl",
    "game": "tanks",
    "mode": "brawl",
    "seed": 12011,
    "maxTurns": 600,
    "rounds": 7,
    "rotation": 3,
    "seats": ["botA", "botB", "botC", "botD"],
    "seatNames": ["Bot A", "Bot B", "Bot C", "Bot D"],
    "sourceHashes": ["shaA", "shaB", "shaC", "shaD"]
  }
}
```

---

## 4. 智能自动排位调度器（`tools/nodes.cjs`）

### 4.1 排位算法（分赛道独立）
1. **新人定级优先（Placement Catch-up）**：本赛道内场次 `< placementGames`（1v1 默认 12，4人默认 16）者优先做 `anchor`，挑选交手最少且跨越不同分段的对手快速定级。
2. **头部/焦灼对局优先（Close-Rating & Top-Table）**：全员过定级线后，70% 概率选取高分头部（前 6）或分差最小且交手最少的组合，加速榜首与中游排序收敛；30% 概率按最少场次兜底防饿死。
3. **公平轮换**：2 人赛道同对交替先后手；4 人赛道走 24 种全排列；种子池轮换。
4. **多赛道配比**：`state.scheduler` 持久化 `{ enabled: true, targetQueue: 16, placementGames: { duel: 12, ffa: 16 }, tracks: { 'duel-standard': { enabled: true, weight: 1 }, 'duel-supply': { enabled: true, weight: 1 }, 'ffa': { enabled: true, weight: 1 }, 'tank-brawl': { enabled: true, weight: 2 }, 'maze-duel': { enabled: true, weight: 1 }, 'maze-ffa': { enabled: true, weight: 1 } } }`。这里的 `weight` 表示各赛道在**活跃计算槽中的长期占用比例**（scheduler 按 queued+leased 活跃任务的加权欠额补单），不是胜率、积分或优先级权重。

### 4.2 中心端全部接口（严禁修改 `web/**`）
- `POST /api/nodes/register` — 节点注册/重连（校验可选 `CRICKET_NODE_SECRET`）
- `POST /api/nodes/heartbeat` — 心跳 + 遥测（含 `cpuPct, selfCpuPct, foreignCpuPct, memUsedMb, memTotalMb, governorState, effectiveConcurrency, maxConcurrency, priority, localState, outboxCount, activeTasks, radminIp, matchesPerMin, avgMatchMs`）+ 续租 + 领单 + 下发 `control: { desiredState, concurrencyOverride, tracksOverride, schedulerEnabled }`
- `POST /api/nodes/result` — 单条幂等回报（含离线迟到补交）
- `POST /api/nodes/results/batch` — 批量幂等补交（上限 32 MB）
- `GET /api/nodes` & `GET /api/nodes/overview` — 集群总览（节点遥测/避让状态、赛道进度、队列深度、近期战果、本机 Radmin/LAN 地址）
- `POST /api/nodes/control` — 单节点控制（`pause` / `resume` / `drain` / `setConfig` / `remove`）
- `POST /api/nodes/scheduler` — 调度器控制（`enabled` / `targetQueue` / `tracks` / `placementGames` / `pumpNow` / `clearFailed`）
- `GET /api/rotation` — 联动真实排位调度器状态
- `GET /_cluster/` — 挂载独立文件 `tools/cluster-console.html`（**不在 `web/` 目录内，完全不干扰前端页面开发**），打开即可视化监控和控制所有 Radmin/Linux 计算节点与自动排位！
- 中心监听：`tools/arena.cjs` 默认 `HOST = process.env.HOST || '0.0.0.0'`，启动日志直接打印 Radmin VPN 地址（如 `http://26.146.121.209:8100`）与集群总控地址 `http://127.0.0.1:8100/_cluster/`。

---

## 5. 性能优先执行池（`node-kit/lib/fast-pool.mjs` + `match-worker.mjs`）

- 去掉旧版每席位 `new Worker` + `vm.createContext` + 每回合 `postMessage` 序列化！
- 维护常驻 Match Worker 池（按 Governor 输出的 `effectiveConcurrency` 动态扩缩容：扩容立即起新 Worker，缩容待多余槽位跑完后释放，不中断进行中对局）；
- 每个 `match-worker.mjs` 启动时即应用 OS 进程/线程低优先级，并在**单线程内同步跑完整局**，按 `sha256` 缓存编译后的 bot 工厂（每局 `createInstance()` 生成干净闭包状态 + 静音 `console`，释放 V8 JIT 极限速度）；
- 仅保留单局硬看门狗超时（45s 常规 / 60s 迷宫）：超时仅 `worker.terminate()` 杀掉该槽位并立刻重建，零影响其他槽位。

### 5.1 明确信任边界（Trusted-Bot-Only）

`node-kit/lib/direct-match.mjs` 是**可信 bot 高速执行器 + 超时看门狗**，不是抵御恶意/不可信代码的安全沙箱。当前产品决策是性能优先：只允许中心已收录、操作者信任的 bot 源码进入分布式执行；不做公开匿名上传执行。源码 `sha256` 校验、危险标识符检查和 `console` 静音用于防误用、防串局与减少意外全局访问，不能阻止蓄意攻击者绕过 JS 级检查。若未来开放不可信公开上传，必须改成真正的进程、容器、seccomp/Job Object 或 VM 隔离后再执行。

FFA 分布式执行器固定声明 `cricket-arena/ffa-standard-1.0.0`，与中心 `tools/ffa-arena.cjs` 的计分/回放规则版本对齐；训练工作区中可能另存实验或冻结的核心版本，不能把它们混同为分布式 FFA 契约版本。

---

### 5.2 控制面口令与移除语义

- `POST /api/nodes/control` 与 `POST /api/nodes/scheduler` 是管理面。显式设置 `CRICKET_ADMIN_SECRET` 时，所有非空管理请求必须带 `Authorization: Bearer <secret>`、`X-Admin-Secret` 或 JSON `secret`；未显式设置但配置了 `CRICKET_NODE_SECRET` 时，非回环调用沿用该节点口令，本机 `127.0.0.1` / `::1` 的 `/_cluster/` 保持无摩擦可用。
- `remove` 不是简单删行：中心在 `state.revoked[nodeId]` 写入 tombstone（最多保留最近 500 个）。被移除节点继续使用旧身份注册或心跳会得到 `403 { revoked: true }`；节点端停止自动重连并进入 STOPPED。只有操作者在本地明确点击「重新连接」时，节点才丢弃旧身份并以新 `nodeId` 注册。中心状态真正重置、没有 tombstone 时的 `401` 仍会按原逻辑自动重新注册。

## 6. 便携桌面 UI + Linux 无头模式 + 一键打包

### 6.1 节点端独立 UI（`node-kit/ui/index.html`）
严格致敬 `D:\projects\AEVD\agi_link\ui\index.html` 的 **Structural Swiss Instrument** 视觉体系（零外部 CDN，单文件 HTML）：
- Dark (`#0c0d0f`/`#121417`/`#23262e`/`#f05a28`) & Light (`#f1f0ec`) 双主题切换、1px 细线网格、等宽数值对齐；
- **Top 54px Header**：`CRICKET NODE` 几何标志 + 节点名/预设标签 + 状态芯片（`ONLINE` 绿 / `YIELDING` 黄 / `STANDBY` 橙 / `FLUSHING` 橙 / `PAUSED` 黄 / `STOPPED` 红）+ 中心地址复制按钮 + 运行时长 + 主题切换 /「暂停接单」/「急停」；
- **Alert Strip**：主服离线待命、存在待补交 Outbox、或正在避让外部游戏负载时显式提示；
- **4-Column Flush Telemetry Strip**：
  1. `Host / Foreign CPU`（总 CPU + 外来 CPU 拆分 + Sparkline）；
  2. `Memory`（已用/总量 + 进度条）；
  3. `Throughput`（局/分钟 + 平均单局 ms + Sparkline）；
  4. `Compute & Outbox`（当前并发 `active / effective / max`、已完成 `DONE`、待补交 `OUTBOX`、失败 `ERRS`）；
- **左侧 4 Tabs**：`实时对局流`、`在飞槽位`、`待补交队列`（一键补交）、`节点体检`（Node/引擎SHA/Radmin网卡/中心延迟）；
- **右侧 336px Inspector**：
  1. `Hub & Link`（中心地址、Radmin IP、心跳 RTT、一键测连/重连/补交）；
  2. `Resource Governor`（一键切换 `auto` 闲时吃满自动避让 / `half` 半载 / `fixed` 固定、优先级 `low`/`below_normal`/`normal`、硬件预设快速套用 `i7-12500h` / `i5-9400` / `i3-9100t`、最大并发步进器、避让进程名列表、赛道开关）；
  3. `Quick Config`（在线修改中心 Radmin URL、节点名、口令，保存写入 `config.json` 并热重连）。

### 6.2 双端启动与便携打包
- **Windows 桌面便携版**：`start_node_ui.bat` → `tray_launcher.ps1`（改自 `agi_link/tray_launcher.ps1`，STA WinForms 系统托盘 + 单实例互斥锁 + 无管道死锁日志 + **Edge `--app=http://127.0.0.1:18810/ui --window-size=1340,860`** 独立应用窗口）；
- **Linux 无头版**：`start-headless.sh` + `cricket-node.service.example`（`node agent.mjs --headless --coordinator ... --secret ... --preset linux-server`）；
- **一键打包脚本 `tools/pack-node-kit.mjs`**：
  - 自动从主仓同步 4 套冻结引擎至 `node-kit/engines/` 并生成 `engines-manifest.json`；
  - 纯 Node 零依赖写出跨平台便携压缩包 `artifacts/CricketNode_Portable.zip`；
  - 支持 `--preset <name> --coordinator http://26.146.121.209:8100 --secret <sec>` 预烤配置，以及 `--fleet` 一键输出通用包 + 三台 Radmin 实机专用预配包（`CricketNode_i7-12500h.zip`、`CricketNode_i5-9400.zip`、`CricketNode_i3-9100t.zip`）！

---

## 7. SWE-2.1 阶段分工（严格零冲突 & 零碰 `web/**`）

| 阶段 | 执行者 | 独占文件范围 | 禁区 |
|---|---|---|---|
| **Phase 1A** | SWE-2.1 (Worker A) | `tools/nodes.cjs`, `tools/arena.cjs`, `games/maze-tanks/platform/arena.cjs`, `tools/cluster-console.html` | **严禁改动 `web/**`**、冻结引擎、`node-kit/**`、`training/**` |
| **Phase 1B** | SWE-2.1 (Worker B) | `node-kit/**`, `tools/pack-node-kit.mjs` | **严禁改动 `web/**`**、`tools/nodes.cjs`、`tools/arena.cjs`、`games/**`、`training/**` |
| **Phase 2** | SWE-2.1 (Worker C) | `tools/test-distributed-nodes.mjs`（及联调微小修复） | **严禁改动 `web/**`**、冻结引擎 |
