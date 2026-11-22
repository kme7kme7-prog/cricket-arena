'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {isDeepStrictEqual} = require('node:util');
const {suite, sha256, withBot, play, batch, publicStats} = require('./match.js');
const {LIMIT, ATTEMPT_LIMIT, readJson, writeJson, atomicJson, records, locked,
  readBudget, reserveDraft, checkLegacyBudget, startLegacy, finishLegacy, matchingReport} = require('./budget.js');
const LABEL = {win: '胜', loss: '负', draw: '平'};
const SIDE = ['蓝', '红'];

function readSource(file) {
  const source = fs.readFileSync(file);
  if (source.length === 0 || source.length > 65536) throw new Error('bot.js 必须为 1–65536 字节');
  try { new TextDecoder('utf-8', {fatal: true}).decode(source); }
  catch { throw new Error('bot.js 必须使用 UTF-8'); }
  return source;
}

function findHash(hashes, key) {
  if (!/^[a-f0-9]{8,64}$/.test(key)) throw new Error('请输入完整 SHA-256 或至少 8 位的哈希前缀');
  const matches = Array.from(hashes).filter(hash => hash.startsWith(key));
  if (matches.length !== 1) throw new Error('找不到唯一的已测版本，请用 status 核对哈希');
  return matches[0];
}

function findRecord(all, key) {
  const hash = findHash(all.map(rec => rec.sha256), key);
  return all.find(rec => rec.sha256 === hash);
}

function line(stats) {
  const {id, seat, seed, outcome, turns, land, army, elapsedMs} = stats;
  return `${id}｜图 ${seed}｜${SIDE[seat]}方 ${LABEL[outcome]}｜${turns} 回合｜领地 ${land.join(':')}｜兵力 ${army.join(':')}｜${elapsedMs} ms`;
}

function display(rec) {
  console.log(`第 ${rec.index} 批 · ${rec.sha256} · ${rec.elapsedMs} ms`);
  for (const game of rec.games) console.log(line(game));
}

function sourceFrom(rec) {
  const source = Buffer.from(rec.source, 'base64');
  if (sha256(source) !== rec.sha256) throw new Error('练习档案中的源码哈希不符');
  return source;
}

function exportSubmission(root, rec) {
  const {source: _, ...receipt} = rec;
  const parent = path.join(root, 'submissions');
  const out = path.join(parent, rec.sha256);
  fs.mkdirSync(parent, {recursive: true});
  if (fs.existsSync(out)) {
    if (sha256(readSource(path.join(out, 'bot.js'))) !== rec.sha256 ||
        !isDeepStrictEqual(readJson(path.join(out, 'receipt.json')), receipt)) {
      throw new Error(`选稿目录已有不同内容，请移走后重试：${out}`);
    }
    return out;
  }
  const stage = fs.mkdtempSync(path.join(parent, '.submission-'));
  try {
    fs.writeFileSync(path.join(stage, 'bot.js'), sourceFrom(rec), {flag: 'wx'});
    writeJson(path.join(stage, 'receipt.json'), receipt);
    fs.renameSync(stage, out);
  } finally {
    if (fs.existsSync(stage)) {
      for (const name of fs.readdirSync(stage)) fs.unlinkSync(path.join(stage, name));
      fs.rmdirSync(stage);
    }
  }
  return out;
}

async function runLegacy(config, budget, bot, args) {
  const {evaluate, parseArgs} = require('./legacy/evaluate.cjs');
  const options = parseArgs(args);
  const {opponents, sizes, seeds, slots, maxTurns, out} = options;
  const source = readSource(bot), hash = sha256(source);
  const key = sha256(JSON.stringify(['legacy/1', config.fingerprint, hash,
    opponents.map(entry => [entry.id, entry.sha256]), sizes, seeds, slots, maxTurns]));
  const prior = budget.legacy.get(key);
  if (prior) {
    const location = path.join(prior.out, 'report.json');
    if (!matchingReport(prior)) throw new Error('已有相同练习，但原报告或回放需要恢复：' + location);
    if (budget.recovered) finishLegacy(budget, prior, true);
    console.log('复用已有可选陪练 · ' + location);
    return;
  }
  const failure = budget.failures.get(key);
  if (failure && !options.retry) {
    console.log('上次可选陪练已中止 · ' + path.join(failure.out, 'report.json'));
    console.log('确认需要重新计算时，请使用 --retry 并指定新的输出目录。');
    process.exitCode = 1;
    return;
  }
  reserveDraft(budget, hash);
  checkLegacyBudget(budget);
  const attempt = {key, sha256: hash, out, games: opponents.length * sizes.length * seeds.length * slots.length};
  const report = await evaluate(config, options, source, key, () => startLegacy(budget, attempt, source));
  const taken = report.counts.fault === 0;
  finishLegacy(budget, attempt, taken);
  if (!taken) process.exitCode = 1;
  console.log('可选陪练报告 · ' + path.join(out, 'report.json'));
}

async function run(root, rules, args) {
  const [command = 'help', key, id, destination] = args;
  if (command === 'help' || command === '--help') {
    console.log([
      'node train.js run [哈希]                跑固定六局，可指定可选陪练中已测的稿件',
      'node train.js status [哈希]              查看练习次数与对手成绩',
      'node train.js replay 哈希 对局ID [路径]  复盘一局并导出 JSON',
      'node train.js submit [哈希]              导出已测稿件，默认当前 bot.js',
      'node train.js legacy-list [easy|hard|classic]  列出 Show1 公开对手及 ID',
      'node train.js legacy --group hard --out 新目录  打进阶组并保存报告及回放',
      '  可选 --opponents luna-sentinel --seeds 11,37 --sizes 14,18 --slots 0,1 --turns 600 --retry',
    ].join('\n'));
    return;
  }
  if (command === 'legacy-list') {
    if (args.length > 2) throw new Error('用法：node train.js legacy-list [easy|hard|classic]');
    const {listEntries} = require('./legacy/index.cjs');
    for (const opponent of listEntries(key)) {
      console.log([opponent.id, opponent.name, opponent.group || 'classic',
        opponent.originalName, opponent.authorModel || opponent.model].filter(Boolean).join(' | '));
    }
    return;
  }
  const maxArgs = {run: 2, status: 2, submit: 2, replay: 4}[command];
  if (command !== 'legacy' &&
      (!Number.isInteger(maxArgs) || args.length > maxArgs || (command === 'replay' && !id))) {
    throw new Error('参数不正确；运行 node train.js help 查看命令');
  }
  root = fs.realpathSync(root);
  const config = suite(root, rules);
  const practice = path.join(root, '.practice');
  const phase = path.join(practice, rules);
  const dir = path.join(practice, config.fingerprint);
  const budget = () => readBudget(practice, phase, rules);
  const bot = path.join(root, 'bot.js');
  if (command === 'legacy') {
    return locked(phase, () => runLegacy(config, budget(), bot, args.slice(1)));
  }
  if (command === 'run') {
    return locked(phase, async () => {
      const book = budget(), all = records(dir);
      const current = key ? null : readSource(bot);
      const hash = key ? findHash(book.drafts, key) : sha256(current);
      const prior = all.find(rec => rec.sha256 === hash);
      if (prior) {
        console.log(`复用已有练习 · ${all.length}/${LIMIT} 个版本`);
        display(prior);
        return;
      }
      reserveDraft(book, hash);
      const archived = book.fixed.get(hash);
      const source = current || (archived ? sourceFrom(archived) : readSource(path.join(phase, 'sources', hash + '.js')));
      if (sha256(source) !== hash) throw new Error('可选陪练稿件快照的内容哈希不符');
      const started = performance.now();
      let checkDeadline;
      const games = await batch(config, source, (_, check) => { checkDeadline = check; });
      const rec = {
        schema: 1, suite: config.fingerprint, rules, sha256: hash, index: all.length + 1,
        maxTurns: config.maxTurns, matchMs: config.matchMs, turnMs: config.turnMs,
        completedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started),
        games, source: source.toString('base64'),
      };
      fs.mkdirSync(dir, {recursive: true});
      atomicJson(path.join(dir, `${hash}.json`), rec, checkDeadline);
      for (const game of games) console.log(line(game));
      console.log(`记录第 ${rec.index}/${LIMIT} 批 · ${rec.elapsedMs} ms · ${hash}`);
    });
  }
  if (command === 'status') {
    const all = records(dir);
    const {drafts, legacy, attempts} = budget();
    console.log(`本轮共用稿件 ${drafts.size}/${LIMIT} · 可选配置 ${legacy.size}/${LIMIT} · 可选计算已启动 ${attempts.length}/${ATTEMPT_LIMIT}`);
    console.log(`已完成 ${all.length}/${LIMIT} 批 · 套题 ${config.fingerprint}`);
    console.log(`固定六局每局最多 ${config.maxTurns} 回合 · 单局 ${config.matchMs / 1000} 秒 · 每次动作 ${config.turnMs / 1000} 秒`);
    const hash = key && findHash(drafts, key);
    for (const rec of all) if (!hash || rec.sha256 === hash) display(rec);
    if (hash) {
      for (const entry of legacy.values()) {
        if (entry.sha256 === hash) console.log('可选陪练 · ' + path.join(entry.out, 'report.json'));
      }
    }
    return;
  }
  if (command === 'submit') {
    return locked(phase, () => {
      const hash = key ? findHash(budget().drafts, key) : sha256(readSource(bot));
      const rec = records(dir).find(entry => entry.sha256 === hash);
      if (!rec) {
        const command = budget().drafts.has(hash) ? 'node train.js run ' + hash : 'node train.js run';
        throw new Error('该稿缺少固定六局凭证，请先运行 ' + command);
      }
      const out = exportSubmission(root, rec);
      console.log(`已导出 ${rec.sha256}\n${path.join(out, 'bot.js')}\n${path.join(out, 'receipt.json')}`);
    });
  }
  const rec = findRecord(records(dir), key);
  const game = config.games.find(entry => entry.id === id);
  if (!game) throw new Error('未知对局 ID，请使用 status 显示的首列');
  const out = path.resolve(destination || `replay-${id}.json`);
  await withBot(config, sourceFrom(rec), async runner => {
    const {stats, replay, checkDeadline} = await play(config, runner, game, true);
    const expected = rec.games.find(entry => entry.id === id);
    if (!isDeepStrictEqual(publicStats(expected), publicStats(stats))) {
      throw new Error('回放动作或终局与记录不同。请检查程序是否读取时间或其它外部随机源。');
    }
    atomicJson(out, replay, checkDeadline, true);
    console.log(`回放已导出：${out}\n${line(stats)}`);
  });
}

function main(root, rules) {
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  run(root, rules, process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {main, readSource, readJson, line};
