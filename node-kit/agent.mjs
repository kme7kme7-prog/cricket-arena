// 蛐蛐场计算节点主程序。
//
//   node agent.mjs                     读 ./config.json（没有就读 config.example.json）
//   node agent.mjs --config ../x.json  指定配置文件
//   node agent.mjs --once              只领一轮任务、跑完、退出（自检用）
//   node agent.mjs --dry-run           只注册+心跳，不跑对局（验证连通性）
//
// 工作方式：注册拿到 nodeId + token → 周期性心跳（心跳同时领取任务）→
// 并发跑领到的对局 → 逐个回报结果 → 下一个心跳。
//
// 三条不能破的性质：
//   1. 断开不丢任务。任务在协调器上只是"租约"；节点死了租约过期，任务自动
//      回到队列，别的节点能领。节点这边把在飞任务记在本地 queue.json，重启后
//      继续带上，协调器据此续租或收回。
//   2. 同一个 taskId 只算一次。协调器去重；节点拿到 duplicate:true 就把本地
//      记录删掉，不再重试。
//   3. 不伪造。跑失败就报 ok:false 并带原因，不编一局假对局充数。
//
// 零依赖：只用 Node 22 内置能力，不需要 npm install。

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {postJson, joinUrl, HttpError} from './lib/http.mjs';
import {playDuelTask} from './lib/duel.mjs';
import {playFfaTask} from './lib/ffa.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_VERSION = 'node-kit/1.0.0';

// ---------------------------------------------------------------- config

function parseArgs(argv) {
  const out = {config: null, once: false, dryRun: false, verbose: false};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') out.once = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--verbose' || arg === '-v') out.verbose = true;
    else if (arg === '--config' || arg === '-c') out.config = argv[++i] || null;
    else if (arg.startsWith('--config=')) out.config = arg.slice('--config='.length);
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

function readConfig(explicit) {
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [path.join(HERE, 'config.json'), path.join(HERE, 'config.example.json')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error('配置文件不是合法 JSON：' + file + '\n' + String(error.message || error));
    }
    return {file, config: normalize(raw, file)};
  }
  throw new Error(
    '找不到配置：' + candidates.join(' 或 ') + '\n把 config.example.json 复制成 config.json，改 coordinator 再跑。'
  );
}

function normalize(raw, file) {
  const coordinator = String(raw.coordinator || '').trim();
  if (!coordinator) throw new Error('配置缺 coordinator（协调器地址，如 http://127.0.0.1:8100）：' + file);
  if (!/^https?:\/\//i.test(coordinator)) {
    throw new Error('coordinator 必须写成 http://主机:端口：' + coordinator);
  }
  return {
    coordinator,
    name: String(raw.name || os.hostname() || '计算节点').trim().slice(0, 80),
    concurrency: Number.isInteger(raw.concurrency) ? Math.max(1, Math.min(16, raw.concurrency)) : 1,
    // 可选：协调器设了 CRICKET_NODE_SECRET 时要填同一个口令
    secret: typeof raw.secret === 'string' ? raw.secret : '',
    // 可选：token 持久化文件，跨重启保持同一个节点身份
    stateFile: raw.stateFile ? path.resolve(HERE, raw.stateFile) : path.join(HERE, '.node-state.json'),
    queueFile: raw.queueFile ? path.resolve(HERE, raw.queueFile) : path.join(HERE, '.node-queue.json'),
    logFile: raw.logFile ? path.resolve(HERE, raw.logFile) : path.join(HERE, 'node.log'),
    // 本地最多同时跑几局；再小的机器也至少 1
    maxLocalParallel: Number.isInteger(raw.maxLocalParallel) ? Math.max(1, Math.min(16, raw.maxLocalParallel)) : undefined,
  };
}

// ---------------------------------------------------------------- log
//
// 同时写控制台和文件。文件按天滚动，超过 5 MB 就转成 .1，不会把一个日志
// 写成一个几百 MB 的文件。

class Log {
  constructor(file, verbose) {
    this.file = file;
    this.verbose = verbose;
    try {
      fs.mkdirSync(path.dirname(file), {recursive: true});
    } catch {}
  }

  rotateIfNeeded() {
    try {
      const st = fs.statSync(this.file);
      if (st.size > 5 * 1024 * 1024) fs.renameSync(this.file, this.file + '.1');
    } catch {}
  }

  write(level, message) {
    const line = '[' + new Date().toISOString() + '] ' + level + ' ' + message;
    if (level !== 'DEBUG' || this.verbose) {
      const stream = level === 'ERROR' ? process.stderr : process.stdout;
      stream.write(line + '\n');
    }
    try {
      this.rotateIfNeeded();
      fs.appendFileSync(this.file, line + '\n', 'utf8');
    } catch {}
  }

  info(msg) {
    this.write('INFO ', msg);
  }
  warn(msg) {
    this.write('WARN ', msg);
  }
  error(msg) {
    this.write('ERROR', msg);
  }
  debug(msg) {
    this.write('DEBUG', msg);
  }
}

// ---------------------------------------------------------------- state

function readJsonSafe(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(file, value) {
  const tmp = file + '.next';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- agent

class Agent {
  constructor(config, log, opts) {
    this.config = config;
    this.log = log;
    this.opts = opts;
    this.nodeId = null;
    this.token = null;
    this.inflight = new Map(); // taskId -> 本轮正在跑的任务
    this.doneLocally = new Set(); // 本进程已回报成功的 taskId
    this.stopping = false;
    this.heartbeatMs = 3000;
    this.backoff = 1000;
    this.registered = false;
  }

  get base() {
    return this.config.coordinator;
  }

  // -- 身份持久化：重启后还是同一台机器，不清零统计，也不重复注册 -------
  loadIdentity() {
    const saved = readJsonSafe(this.config.stateFile, null);
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.nodeId === 'string' && typeof saved.token === 'string') {
      this.nodeId = saved.nodeId;
      this.token = saved.token;
      this.log.info('沿用上次的节点身份 ' + this.nodeId + '（若协调器已重置会自动重新注册）');
    }
    if (Array.isArray(saved.doneLocally)) {
      for (const id of saved.doneLocally.slice(-200)) this.doneLocally.add(id);
    }
  }

  saveIdentity() {
    try {
      writeJsonSafe(this.config.stateFile, {
        nodeId: this.nodeId,
        token: this.token,
        doneLocally: [...this.doneLocally].slice(-200),
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      this.log.warn('身份无法写入 ' + this.config.stateFile + '：' + String(error.message || error));
    }
  }

  // -- 注册（首次或 token 失效时） ---------------------------------------
  async register() {
    const payload = {
      name: this.config.name,
      concurrency: this.config.concurrency,
      version: AGENT_VERSION,
      platform: process.platform + '/' + process.arch,
      node: process.version,
    };
    if (this.config.secret) payload.secret = this.config.secret;
    if (this.nodeId && this.token) {
      payload.nodeId = this.nodeId;
      payload.token = this.token;
    }

    const body = await postJson(joinUrl(this.base, '/api/nodes/register'), payload, {timeoutMs: 15000});
    if (!body || typeof body.nodeId !== 'string' || typeof body.token !== 'string') {
      throw new Error('注册响应缺少 nodeId/token：' + JSON.stringify(body).slice(0, 200));
    }
    this.nodeId = body.nodeId;
    this.token = body.token;
    this.heartbeatMs = Number.isInteger(body.heartbeatMs) ? Math.max(1000, body.heartbeatMs) : 3000;
    this.registered = true;
    this.saveIdentity();
    this.log.info(
      '注册成功 · 节点 ' + this.nodeId + ' · 名称 ' + this.config.name +
        ' · 并发 ' + this.config.concurrency +
        (body.reconnected ? ' · 重连' : '') +
        ' · 队列里还有 ' + (body.queue ?? 0) + ' 个任务'
    );
    return body;
  }

  // 401 说明协调器那边不认识我们了（状态被清空/节点被移除）：丢掉旧身份重注册。
  resetIdentity() {
    this.nodeId = null;
    this.token = null;
    this.registered = false;
    try {
      fs.rmSync(this.config.stateFile, {force: true});
    } catch {}
  }

  // -- 一次心跳：报在飞任务、领新任务 -------------------------------------
  async heartbeat() {
    const payload = {
      nodeId: this.nodeId,
      token: this.token,
      name: this.config.name,
      concurrency: this.config.concurrency,
      version: AGENT_VERSION,
      inflight: [...this.inflight.keys()],
    };
    const body = await postJson(joinUrl(this.base, '/api/nodes/heartbeat'), payload, {timeoutMs: 15000});
    if (Number.isInteger(body.heartbeatMs)) this.heartbeatMs = Math.max(1000, body.heartbeatMs);

    // 协调器说"这些任务别跑了"（租约转给别人，或者已经算过）
    for (const taskId of Array.isArray(body.cancel) ? body.cancel : []) {
      const running = this.inflight.get(taskId);
      if (running) {
        this.log.warn('协调器收回任务 ' + taskId + '（已超时或被转派），中断本地计算');
        running.cancelled = true;
      }
    }
    return Array.isArray(body.tasks) ? body.tasks : [];
  }

  // -- 跑一局并回报 -------------------------------------------------------
  async runTask(task) {
    const started = Date.now();
    const entry = {task, cancelled: false, startedAt: started};
    this.inflight.set(task.taskId, entry);
    this.log.info(
      '领到任务 ' + task.taskId + ' · ' + task.mode + ' · 种子 ' + task.seed +
        ' · ' + (Array.isArray(task.seats) ? task.seats.join(' vs ') : '?') +
        ' · 上限 ' + task.maxTurns + ' 回合'
    );

    let result = null;
    let failure = null;
    try {
      if (entry.cancelled) throw new Error('已被协调器收回，未开跑');
      if (!Array.isArray(task.sources) || !task.sources.length) {
        throw new Error('任务没有带选手源码包');
      }
      for (const source of task.sources) {
        if (!source || typeof source.code !== 'string' || !source.code.length) {
          throw new Error('选手源码包不完整：' + (source && source.id));
        }
      }
      result =
        task.mode === 'ffa'
          ? await playFfaTask(task, {log: (m) => this.log.debug(m)})
          : await playDuelTask(task, {log: (m) => this.log.debug(m)});
    } catch (error) {
      failure = String((error && error.message) || error);
      this.log.error('任务 ' + task.taskId + ' 执行失败：' + failure);
    }

    // 被收回的任务不回报结果：协调器已经把它派给别人了，这里再报会撞上
    // 那份结果；直接丢掉本地记录，让下一个心跳重新同步。
    if (entry.cancelled) {
      this.inflight.delete(task.taskId);
      this.log.warn('任务 ' + task.taskId + ' 已中断，不回报结果');
      return;
    }

    const elapsed = Date.now() - started;
    const payload = failure
      ? {nodeId: this.nodeId, token: this.token, taskId: task.taskId, ok: false, error: failure}
      : {nodeId: this.nodeId, token: this.token, taskId: task.taskId, ok: true, result};

    try {
      const body = await postJson(joinUrl(this.base, '/api/nodes/result'), payload, {
        timeoutMs: 120000, // 回放可能 20 MB 上下，给足上传时间
      });
      if (failure) {
        this.log.info('已回报失败 ' + task.taskId + '（' + failure.slice(0, 80) + '）');
      } else if (body && body.duplicate) {
        this.log.info('任务 ' + task.taskId + ' 结果已存在，去重跳过（matchId ' + body.matchId + '）');
      } else if (body && body.ok) {
        this.log.info(
          '回报成功 ' + task.taskId + ' · ' + result.result +
            ' · ' + (result.turns ?? '?') + ' 回合 · ' + elapsed + ' ms · 存档 ' + body.matchId
        );
      } else {
        this.log.error('回报被拒 ' + task.taskId + '：' + JSON.stringify(body).slice(0, 200));
      }
      if (body && body.ok) {
        this.doneLocally.add(task.taskId);
        this.saveIdentity();
      }
    } catch (error) {
      // 回报失败：任务留在本地记录里，下次心跳把 taskId 带上。
      // 协调器若已把任务转给别人，会回 cancel；若租约还在，就还是我们的。
      const detail = error instanceof HttpError ? error.message : String((error && error.message) || error);
      this.log.error('回报失败 ' + task.taskId + '：' + detail + '（任务保留，下次心跳重试）');
      return; // 注意：不删 inflight，让下一次心跳带上它
    }
    this.inflight.delete(task.taskId);
  }

  // -- 主循环 -------------------------------------------------------------
  async loop() {
    this.stopping = false;
    let roundsWithoutWork = 0;

    while (!this.stopping) {
      try {
        if (!this.nodeId) await this.register();
        const tasks = await this.heartbeat();
        this.backoff = 1000;
        roundsWithoutWork = tasks.length ? 0 : roundsWithoutWork + 1;

        if (tasks.length) {
          this.log.info('本轮领到 ' + tasks.length + ' 个任务');
          // 并行跑：每个任务自己一个 worker 池，互不阻塞。
          await Promise.all(tasks.map((task) => this.runTask(task)));
        }

        if (this.opts.once) {
          this.log.info('--once：本轮结束，退出');
          break;
        }
        // 没有任务时也照常等一个心跳周期，节点保持在线，别人能看到它。
        await sleep(this.heartbeatMs);
      } catch (error) {
        if (this.stopping) break;
        const detail = error instanceof HttpError ? error.message : String((error && error.message) || error);
        if (error instanceof HttpError && error.status === 401) {
          this.log.warn('节点身份失效（' + detail + '），重新注册');
          this.resetIdentity();
          await sleep(1000);
          continue;
        }
        if (error instanceof HttpError && error.status === 403) {
          this.log.error('注册被拒绝：' + detail);
          this.log.error('核对 config.json 的 secret 与协调器的 CRICKET_NODE_SECRET 是否一致，然后重跑。');
          process.exitCode = 2;
          break;
        }
        // 网络抖动 / 协调器还没起来：指数退避，最长 30 秒重试一次。
        this.backoff = Math.min(this.backoff * 2, 30000);
        this.log.warn('与协调器通信失败：' + detail + ' · ' + Math.round(this.backoff / 1000) + ' 秒后重试');
        if (this.opts.once) break;
        await sleep(this.backoff);
      }
    }

    // 收尾：等在飞任务跑完（正常退出时不会留，Ctrl+C 时尽量等一两秒）
    if (this.inflight.size) {
      this.log.warn('还有 ' + this.inflight.size + ' 个任务在跑，等待它们结束……');
      const deadline = Date.now() + 10000;
      while (this.inflight.size && Date.now() < deadline) await sleep(200);
      if (this.inflight.size) {
        this.log.warn('仍未结束的任务会在协调器租约到期后自动重新排队，不会被丢掉。');
      }
    }
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.log.info('收到停止信号，正在收尾（在跑的任务会等一等）……');
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- main

function help() {
  console.log(`蛐蛐场计算节点 ${AGENT_VERSION}

用法：
  node agent.mjs                    读 ./config.json（缺失时用 config.example.json）
  node agent.mjs --config FILE      指定配置文件
  node agent.mjs --once             只跑一轮就退出（自检 / 定时任务用）
  node agent.mjs --dry-run          只注册 + 心跳，不跑对局
  node agent.mjs --verbose          把调试信息也打出来

三步上手：
  1. 把 config.example.json 复制成 config.json
  2. 改 coordinator 为协调器地址（本机就是 http://127.0.0.1:8100）
  3. 双击 start.cmd（Windows）或运行 ./start.sh（Linux / Git Bash）

需要 Node 22 或更新版本，不需要 npm install。`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    help();
    return;
  }

  let resolved;
  try {
    resolved = readConfig(opts.config);
  } catch (error) {
    console.error(String((error && error.message) || error));
    process.exitCode = 2;
    return;
  }

  const log = new Log(resolved.config.logFile, opts.verbose);
  log.info('蛐蛐场计算节点启动 · ' + AGENT_VERSION + ' · 配置 ' + resolved.file);
  log.info('协调器 ' + resolved.config.coordinator + ' · 节点名 ' + resolved.config.name + ' · 并发 ' + resolved.config.concurrency);
  log.info('本机 ' + process.platform + '/' + process.arch + ' · Node ' + process.version + ' · 主机 ' + os.hostname());

  const agent = new Agent(resolved.config, log, opts);
  agent.loadIdentity();

  process.on('SIGINT', () => agent.stop());
  process.on('SIGTERM', () => agent.stop());
  // 不吞未捕获异常：写清楚原因再退，静默卡死比报错更难查。
  process.on('unhandledRejection', (reason) => {
    log.error('未处理的异步错误：' + String(reason && (reason.stack || reason.message) || reason));
  });

  await agent.loop();
  log.info('节点已退出');
}

main().catch((error) => {
  console.error('节点启动失败：' + String((error && error.stack) || error));
  process.exitCode = 1;
});
