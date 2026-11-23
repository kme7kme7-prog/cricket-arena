# 蛐蛐场计算节点

一台机器算不快，就多接几台。这个包是**计算节点**：解压 → 改一个地址 → 跑一个脚本，
它就自动连上协调器、自动领任务、算完自动回报。

**不需要 `npm install`，没有 `node_modules`。** 只用 Node 22 自带能力（含自带引擎）。

---

## 三步上手

### 第 0 步：装 Node

需要 **Node 22 或更新**。到 <https://nodejs.org/> 下载 LTS 装好即可。

检查：

```bash
node -v          # 必须 v22 或 v24 之类，不能是 v18
```

### 第 1 步：解压 + 改一个地址

解压到一个自己找得到的目录，例如 `D:\cricket-node\`。

打开 `config.example.json`，复制一份叫 `config.json`，改 `coordinator`：

```json
{
  "coordinator": "http://127.0.0.1:8100",
  "name": "本机节点",
  "concurrency": 4
}
```

| 字段 | 怎么填 |
|---|---|
| `coordinator` | 协调器地址。**协调器就在这台机器上** → `http://127.0.0.1:8100`；**在云服务器上** → 换成那台机器的 IP 或域名，例如 `http://1.2.3.4:8100` |
| `name` | 随便起，只用来在 `/api/nodes` 里认出是哪台机器 |
| `concurrency` | 同时跑几局。4 核左右填 4；算力小就填 2 |

> Windows 用户可以直接跳过这一步手工复制：双击 `start.cmd` 会自动生成 `config.json`
> 并打开记事本让你改。

### 第 2 步：跑起来

**Windows**：双击 `start.cmd`。

**Linux / macOS / Git Bash**：

```bash
chmod +x start.sh
./start.sh
```

看到这样的输出就对了：

```
INFO  注册成功 · 节点 n-0fbbaaad58db · 名称 本机节点 · 并发 4 · 队列里还有 8 个任务
INFO  领到任务 t1-standard12010 · standard · 种子 12010 · GPT-5.6 Luna vs GPT-6 Sol · 上限 1200 回合
INFO  回报成功 t1-standard12010 · 第 548 回合，红方夺取对方主城 · 548 回合 · 963 ms · 存档 56b2bfa4…
```

窗口关掉就是停止。日志同时写进 `node.log`。

---

## 加第二台、第三台节点

**每台机器都做同样的事**：解压一份、改 `coordinator` 指向同一个协调器（云服务器那个地址）、
起起来。就这样，不需要在协调器上登记什么。

它们会自动分活儿：

- 谁空着谁领，快机器自然算得多
- 同一个任务不会被两台机器同时算（协调器发的是限时租约）
- 一台机器掉线，它没回报的任务会在租约到期后自动回到队列，别的机器接上
- 同一个任务的结果只记一次，重复上报会被识别出来

在协调器上看现状：

```bash
curl http://127.0.0.1:8100/api/nodes
```

`nodes` 里每个节点的 `status`（`online` / `idle` / `offline`）、`tasksDone`、`inflight`
都能看到；`tasks` 是队列统计。

---

## 能跑什么

节点跑的是这个项目已经冻结的两套引擎，规则不在节点上另写一份：

| 赛道 | 引擎 | 内核 |
|---|---|---|
| 双人原版 `standard` | `engines/duel/standard.js` | `internal.js`（SHA `0378eca6…`） |
| 双人断粮 `supply` | `engines/duel/supply.js` | 同上 + 断粮连通性 |
| 四人混战 `ffa` | `engines/ffa/engine/core-runtime.js` | SHA `1b5d7deb…` |

四人和双人的选手名单由协调器决定 —— 协调器先跑一遍**短局探测**，把「不是这种对局的稿件」
（例如把四人稿塞进双人局，每回合都报错或一次都不落子）剔掉，只下发能打的。
探测结论按稿件摘要缓存在协调器上，稿子改了会重新探。

所以节点这边不需要你挑选手，也不需要你配地图。

---

## 配置项全表

只有前三个是必填的。

| 字段 | 默认 | 说明 |
|---|---|---|
| `coordinator` | — | 必填。协调器地址 |
| `name` | 主机名 | 节点名，显示在 `/api/nodes` |
| `concurrency` | `1` | 同时跑几局，1–16 |
| `secret` | 空 | 只在协调器设了 `CRICKET_NODE_SECRET` 时需要，填同一个口令 |
| `logFile` | `node.log` | 日志路径，超过 5 MB 自动轮转成 `.log.1` |
| `stateFile` | `.node-state.json` | 记住节点身份，重启后还是同一台机器，不用重新注册 |
| `queueFile` | `.node-queue.json` | 预留：本地在飞任务记录 |

命令行覆盖：

```bash
node agent.mjs --config ./config.json     # 指定配置文件
node agent.mjs --once                     # 只跑一轮就退出（自检、定时任务用）
node agent.mjs --dry-run                  # 只注册+心跳，不跑对局（只验连通性）
node agent.mjs --verbose                  # 打印调试信息
node agent.mjs --help
```

---

## 排查

**`连不上协调器 … ECONNREFUSED`**
协调器没起，或者地址写错了。先在那台机器上确认 `curl http://<地址>/api/nodes` 有 JSON 返回。

**`注册被拒绝：注册口令不正确`**
协调器设了 `CRICKET_NODE_SECRET`。把同一个口令填进 `config.json` 的 `secret`。

**`协调器返回 401 未知节点`**
协调器的状态被清过。节点会自动重新注册，不用管；如果你想主动换一个新身份，
删掉 `.node-state.json` 再启动。

**一直没任务**
队列空着。协调器那边的选手库可能不够排（比如只有 1 个能打双人局的稿），
或者探测还在跑。用 `curl http://<地址>/api/nodes` 看 `scheduler` 和 `tasks`。

**算得很慢**
`concurrency` 调小到物理核数的一半左右。每个对局席位是一个独立线程，
四个人一局就是四个线程。

---

## 目录结构

```
node-kit/
├── README.md              ← 你正在看的
├── agent.mjs              主程序：注册 → 心跳领任务 → 跑 → 回报
├── config.example.json    配置模板
├── start.cmd              Windows 双击启动
├── start.sh               Linux / Git Bash 启动
├── lib/
│   ├── http.mjs           零依赖 HTTP 客户端（带超时）
│   ├── sandbox.mjs        稿件沙箱：一个席位一个常驻线程，2 秒硬截止
│   ├── duel.mjs           双人局执行器
│   └── ffa.mjs            四人局执行器
└── engines/               ← 冻结引擎的副本，节点不依赖仓库其它目录
    ├── duel/              双人内核 + 地图
    └── ffa/               四人内核
```

引擎文件是从仓库原样复制的，没有改动。核对哈希：

```bash
sha256sum engines/ffa/engine/core-runtime.js
# 必须是 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f
sha256sum engines/duel/internal.js
# 必须是 0378eca679ba32fc3f95f02c3c1560c7adf10d30bcb07ad8e03abfd6e0e82ac9
```
