# 蛐蛐场（ARENA OF BIAS / cricket-arena）公网部署与运维交接文档

> **适用版本**：`master` 分支（前端 4 层视觉体系已全部统一，纯静态原生 ESM + 纯 Node.js 零依赖中心服）  
> **目标读者**：负责公网部署、反代配置、进程守护、安全加固与线上验收的运维同学

---

## 1. 系统架构与运行特征

本项目为 **零第三方依赖、零构建步骤（No `npm install` / No bundler）** 的一体化 Node.js 应用：

- **运行入口**：`node tools/arena.cjs`
- **Node 版本要求**：Node.js `>= 20`（当前开发与压测环境为 Node `v24.22.1`）
- **静态前端根目录**：`web/`（原生 HTML / CSS / ESM JS，无构建产物）
- **数据存储目录**：默认 `artifacts/arena/`（可通过 `ARENA_STORE` 指定到独立数据盘）
- **浏览器本地自由对战**：`/tanks/play/` 与 `/maze/play/` 均在**访客浏览器 Web Worker 本地运行**，不消耗服务器 CPU，也不写回中心服榜单（仅需 `GET /api/maze/bot-source` / `GET /api/tanks/brawl/bot-source` 与 `/maze-engine/*` 只读静态资源）。
- **示例与封面回放**：首页 `/`、擂台机 `/machine/` 及三大观战室默认播放 `web/machine/featured/cover-*.json` 和 `web/showcase/*.json` 精选回放（纯静态只读，首屏响应极快，不依赖实时对局大文件）。

---

## 2. 启动方式与环境变量

### 2.1 环境变量清单

| 变量名 | 默认值 | 线上推荐值 | 说明 |
| --- | --- | --- | --- |
| `HOST` | `0.0.0.0` | `127.0.0.1` | 配合 Nginx / Caddy 反代时绑定回环地址；若内网算力节点直连可保留 `0.0.0.0` 并用防火墙限制端口 |
| `PORT` | `8100` | `8100` | HTTP 监听端口 |
| `ARENA_STORE` | `artifacts/arena` | `/data/cricket-arena`（持久化卷） | 排位状态、对局摘要 `matches.ndjson`、单局 `.json.gz` 归档目录 |
| `CRICKET_AUTONODE` | 未启用（`0`） | `0`（保持关闭） | 公网 Web 节点切勿开启本机算力节点，避免 CPU 抢占 Web 响应 |
| `MAZE_AUTOSEED` | `1` | 已有数据时设 `0` | 首次空库启动时自动补种；生产库已迁移数据时建议设 `0` |

### 2.2 systemd 服务模板（Linux 生产推荐）

```ini
# /etc/systemd/system/cricket-arena.service
[Unit]
Description=Cricket Arena (Arena of Bias) Web & Hub Service
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/srv/cricket-arena
Environment=HOST=127.0.0.1
Environment=PORT=8100
Environment=ARENA_STORE=/srv/cricket-arena/artifacts/arena
Environment=MAZE_AUTOSEED=0
ExecStart=/usr/bin/node /srv/cricket-arena/tools/arena.cjs
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

启动与查看日志：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cricket-arena
sudo systemctl status cricket-arena
journalctl -u cricket-arena -f
```

---

## 3. 全站页面路由表（4 层架构）

> **重要**：`tools/arena.cjs` 内部做了路径别名映射（`PAGE_ALIAS`）和 `/maze-engine/*` 虚拟挂载，**建议由 Nginx 统一反向代理到 `127.0.0.1:8100`**，不要直接把 `web/` 暴露为纯 Nginx 静态目录而绕过 Node（否则 `/generals/standard/`、`/generals/supply/`、`/generals/ffa/` 和 `/maze-engine/*` 会 404）。

| 层级 | URL 路径 | 实际源文件 | 说明 |
| --- | --- | --- | --- |
| **Tier 0 · Hero 主页** | `/` | `web/index.html` + `web/home/*` | 暖纸/墨色 3D 档案架首页（全站唯一带 `/home/boot.js` 加载进度幕的入口） |
| **Tier 1 · 擂台机菜单** | `/machine/` | `web/machine/*` | 三游戏页签切换 + 实时封面回放 + Top-3 榜单（无加载遮罩，秒进） |
| **Tier 2 · 将军棋大厅** | `/generals/` | `web/generals/*` | 3 变体实景微缩卡 + 四榜排位 + Elo 走势抽屉 |
| **Tier 2 · 坦克大战大厅** | `/tanks/` | `web/tanks/*` | 3 玩法卡 + 29 席三榜排位 + 五维能力雷达抽屉 |
| **Tier 2 · 迷宫坦克大厅** | `/maze/` | `web/maze/*` | 3 玩法卡 + 16 席三榜排位 + 五维弹道雷达抽屉 |
| **Tier 3 · 将军棋观战室** | `/generals/standard/` | `web/watch/index.html` + `web/generals/watch.{css,js}` | 1v1 原版三栏观战室（支持关键战报跳转、地块详情、本地 JSON 导入） |
| **Tier 3 · 将军棋四人混战** | `/generals/ffa/` | `web/ffa/index.html` + `web/generals/watch.{css,js}` | 四人混战观战室（支持点击席位切换真实战争迷雾视野） |
| **Tier 3 · 将军棋断粮** | `/generals/supply/` | `web/watch/index.html` + `web/generals/watch.{css,js}` | 补给线断粮观战室（带孤地断粮虚线标记与断粮战报） |
| **Tier 3 · 坦克观战室** | `/tanks/watch/` | `web/tanks/watch/*` | 坦克三栏观战室（主角追踪视角 + 示例/本地回放） |
| **Tier 3 · 坦克自由对战** | `/tanks/play/` | `web/tanks/play/*` | 浏览器本地选车 + 地图选择 + Worker 推演 |
| **Tier 3 · 迷宫观战室** | `/maze/watch/` | `web/maze/watch/*` | 物理反弹剧场 + 浏览器全量引擎哈希校验 + `?local=1` 本地回放 |
| **Tier 3 · 迷宫自由对战** | `/maze/play/` | `web/maze/play/*` | 1v1 / 4 人拖拽排位 + 自定义种子 + 浏览器 ESM Worker 推演 |
| **引擎静态挂载** | `/maze-engine/*` | `games/maze-tanks/{engine,runner,bots}/*` | 由 `tools/arena.cjs` 白名单映射，供浏览器端重算迷宫回放与自由对战 |
| **内部集群总控** | `/_cluster/` | `tools/cluster-console.html` | **仅限内网/运维访问，公网务必拦截！** |

---

## 4. 前后端 API 清单与公网安全加固

### 4.1 公开只读接口（前端公网必需放行 `GET`）

- **全站汇总**：`GET /api/games`
- **将军棋排位与回放**：
  - `GET /api/generals/standard/state`（兼容 `/api/elo?rules=standard`）
  - `GET /api/generals/supply/state`（兼容 `/api/elo?rules=supply`）
  - `GET /api/generals/ffa/state`（兼容 `/api/ffa`）
  - `GET /api/elo/replay?id=<id>`、`GET /api/ffa/replay?id=<id>`
- **经典坦克排位、对局与源码**：
  - `GET /api/tanks/brawl/state`
  - `GET /api/tanks/brawl/matches?limit=500[&bot=<id|name>]`
  - `GET /api/tanks/brawl/replay?id=<id>`
  - `GET /api/tanks/brawl/bot-source?id=<id|name>`
- **迷宫坦克排位、对局与源码**：
  - `GET /api/maze/duel/state`、`GET /api/maze/ffa/state`
  - `GET /api/maze/duel/matches?limit=50`、`GET /api/maze/ffa/matches?limit=50`
  - `GET /api/maze/replay?id=<id>`、`GET /api/maze/roster`
  - `GET /api/maze/bot-source?id=<id>`（`/maze/play/` 自由对战必需）

### 4.2 必须限制/拦截的内部与写入接口（公网安全必做！）

1. **禁止公网访问集群总控与节点分发**：
   - 拦截 `/_cluster`、`/_cluster/*`、`/api/nodes/*`（若希望在公网展示在线节点数，可单独放行 `GET /api/nodes/overview`，其余全部 `403` 或仅允许内网/VPN IP）。
2. **禁止公网调用服务端现场算局与提交写入**：
   - 公网默认应拦截 `POST /api/*`（`POST /api/match`、`POST /api/ffa/*`、`POST /api/tanks/*/match`、`POST /api/maze/*`、`POST /api/invite`），否则外部请求可能打满服务器 CPU。
   - **拦截所有公网 `POST /api/*` 后，全站所有浏览、榜单、观战室和浏览器本地自由对战（`/tanks/play/`、`/maze/play/`）均 100% 正常运行！**

---

## 5. Nginx 生产反代配置模板（含压缩、强缓存与安全规则）

```nginx
server {
    listen 80;
    server_name arena.example.com;
    # 生产建议 301 跳转 HTTPS，并在 443 server 块启用 HTTP/2 + TLS

    # 开启压缩（对 JSON 回放与 JS/CSS 体积缩减 70%–85%）
    gzip on;
    gzip_min_length 1024;
    gzip_comp_level 5;
    gzip_types text/plain text/css application/javascript text/javascript application/json image/svg+xml;

    # 1. 严格拦截集群总控与节点管理接口（仅放行内网/VPN 可改用 allow/deny）
    location ^~ /_cluster {
        return 403;
    }
    location ^~ /api/nodes/ {
        return 403;
    }

    # 2. 公网 API 仅允许 GET/HEAD（阻断外部 POST 触发服务端算局）
    location ^~ /api/ {
        limit_except GET HEAD {
            deny all;
        }
        proxy_pass http://127.0.0.1:8100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }

    # 3. 字体子集（~26 MB）强缓存 1 年，极大提升二次访问速度
    location ^~ /fonts/ {
        proxy_pass http://127.0.0.1:8100;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # 4. 静态精选回放与封面回放缓存 1 天
    location ~ ^/(showcase|machine/featured)/.+\.json$ {
        proxy_pass http://127.0.0.1:8100;
        add_header Cache-Control "public, max-age=86400";
    }

    # 5. 其余页面与静态资源（含路径别名 /generals/standard/、/maze-engine/* 等）
    location / {
        proxy_pass http://127.0.0.1:8100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 6. 数据持久化与备份说明

- **必须持久化目录**：`artifacts/arena/`（或 `ARENA_STORE` 指向的目录）
  - 内含各赛道排位状态 `state.json`、`matches.ndjson` 以及压缩归档的单局回放 `.json.gz`。
  - 每次发版拉取代码（`git pull`）**不会**覆盖 `artifacts/arena/`（已在 `.gitignore` 或独立数据目录中管理），建议每日对该目录做增量快照备份。
- **静态精选回放与字体**：随 Git 仓库一起部署（`web/showcase/`、`web/machine/featured/cover-*.json`、`web/fonts/`），无需额外下载。

---

## 7. 上线前 / 发版后验收脚本

发版重启服务后，在服务器本机执行以下一键检查（全部应输出 `OK` / `PASS`）：

```bash
# 1. 编码与语法守卫
node tools/check-encoding.cjs

# 2. 全站 14 条页面与资源路由 + 6 条实时榜单接口连通性冒烟
node --input-type=module -e "
const base = 'http://127.0.0.1:8100';
const urls = [
  '/', '/machine/',
  '/generals/', '/generals/standard/', '/generals/supply/', '/generals/ffa/',
  '/tanks/', '/tanks/watch/', '/tanks/play/',
  '/maze/', '/maze/watch/', '/maze/play/',
  '/maze-engine/engine/engine.js', '/maze-engine/runner/runner.js',
  '/api/games',
  '/api/generals/standard/state', '/api/generals/supply/state', '/api/generals/ffa/state',
  '/api/tanks/brawl/state', '/api/tanks/brawl/matches?limit=5',
  '/api/maze/duel/state', '/api/maze/ffa/state', '/api/maze/roster',
];
for (const u of urls) {
  const r = await fetch(base + u);
  if (r.status !== 200) throw new Error(u + ' -> ' + r.status);
}
console.log('SMOKE_PASS:', urls.length, 'routes 200 OK');
"
```

### 人工浏览器点检清单（建议 2 分钟过一遍）
1. 打开 `/`：首屏暖纸/墨色加载条走完并揭幕，3D 档案架三张卡可点击切换、卡内实时棋盘/弹道在动；点击「进入擂台机 →」无加载条丝滑切入 `/machine/`。
2. `/machine/`：切换 3 个游戏页签，点击「完整榜单 →」自动平滑滑落到对应二级大厅排行榜。
3. `/generals/` → 点进 `1v1 原版` / `四人混战` / `断粮`：三栏观战室秒开示例对局；四人混战点击右侧席位卡能切换战争迷雾视野；断粮能看到断粮虚线标记与交锋纪事。
4. `/tanks/` → 排行榜显示 29 席（含 Season-1 实名选手），`/tanks/play/` 能本地开打并跳 `/tanks/watch/` 回放。
5. `/maze/` → `/maze/play/` 选车、拖拽互换席位、输入种子开打，跑完自动跳 `/maze/watch/?local=1` 且右上显示「✓ 哈希校验通过」。
6. 公网域名下验证 `/_cluster/` 返回 `403`、`POST /api/match` 返回 `403`。

---

## 8. 常见问题与回滚预案

- **字体首次加载慢**：确认 Nginx 已开启 `/fonts/` 强缓存与 HTTP/2；`/home/boot.js` 已内置 1.2 秒字体超时兜底，绝不会卡死首屏。
- **迷宫自由对战无法跑局**：检查 `/maze-engine/runner/runner.js` 与 `/api/maze/bot-source?id=<id>` 是否均返回 HTTP `200` 且 `Content-Type` 为 `text/javascript` / `application/json`。
- **快速回滚**：纯静态 + 纯 Node 无数据库 schema 迁移风险，直接 `git checkout <上一可用 commit>` + `sudo systemctl restart cricket-arena` 即可秒级回滚。
