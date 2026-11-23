'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const root = __dirname;
const file = name => path.join(root, name);
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const write = (name, bytes) => fs.writeFileSync(name, bytes, {flag: 'wx'});

function main([action = 'list', ...args]) {
  const {values} = parseArgs({args, options: {opponent: {type: 'string'}, seed: {type: 'string'},
    out: {type: 'string'}, run: {type: 'string'}, id: {type: 'string'}, viewer: {type: 'string'}}});
  const roster = read(file('coaches/roster.json'));
  if (action === 'list') {
    for (const item of roster.entries) console.log([item.id, item.name, item.label, item.sha256].join(' · '));
    return;
  }
  assert.ok(['play', 'verify', 'replay'].includes(action), '使用 list、play、verify 或 replay');
  for (const [name, hash] of Object.entries(roster.runtime)) {
    assert.equal(sha(fs.readFileSync(file(name))), hash, '裁判文件摘要不符 ' + name);
  }
  assert.equal(process.version, roster.node, '请使用工作区注明的 Node.js 版本');
  const play = action === 'play';
  const run = path.resolve(play ? values.out : values.run);
  const planPath = path.join(run, 'plan.json');
  const saved = !play || fs.existsSync(planPath) ? read(planPath) : null;
  const id = play ? values.opponent : saved.opponent.id;
  const coach = roster.entries.find(item => item.id === id || item.label === id);
  assert.ok(coach, '未知陪练，请运行 list');
  const coachPath = file('coaches/' + coach.id + '.js');
  assert.equal(sha(fs.readFileSync(coachPath)), coach.sha256, '陪练源码摘要不符');
  const source = play ? fs.readFileSync(path.resolve('bot.js')) : fs.readFileSync(path.join(run, 'bot.js'));
  assert.ok(source.length >= 1 && source.length <= 65536, 'bot.js 须为 1–65,536 UTF-8 字节');
  new TextDecoder('utf-8', {fatal: true}).decode(source);
  const seed = play ? Number(values.seed ?? 12010) : saved.seed;
  const maps = read(file('training/maps.json'));
  const map = maps.maps.find(entry => entry.seed === seed);
  assert.ok(map, '仅支持原固定套题的公开种子 12010、12011、12012');
  const mapFile = path.join(run, 'map.json');
  const keyFile = path.join(run, 'public-rng.key');
  const mapBytes = JSON.stringify({...maps, maps: [map]}) + '\n';
  const key = sha('cricket-arena/duel-coaches/public-practice-rng/1/' + coach.id);
  const plan = {schema: 1, rules: roster.rules, opponent: coach, seed, maps_sha256: sha(mapBytes),
    bot_sha256: sha(source), roster_sha256: sha(fs.readFileSync(file('coaches/roster.json'))),
    rng_key_sha256: sha(Buffer.from(key, 'hex')), games: 2, cap: 1800, match_ms: 60000, turn_ms: 2000};
  const bot = path.join(run, 'bot.js');
  if (saved) {
    assert.deepEqual(saved, plan, '本批输入已改变，请使用新的输出目录');
    assert.equal(sha(fs.readFileSync(bot)), plan.bot_sha256, '冻结稿件摘要不符');
    assert.equal(sha(fs.readFileSync(mapFile)), plan.maps_sha256, '冻结地图摘要不符');
    assert.equal(fs.readFileSync(keyFile, 'utf8'), key + '\n', '公开随机流配置不符');
  } else {
    fs.mkdirSync(run);
    write(bot, source);
    write(mapFile, mapBytes);
    write(keyFile, key + '\n');
    write(planPath, JSON.stringify(plan, null, 2) + '\n');
  }
  const out = path.join(run, 'matches.jsonl');
  const faults = out + '.errors.jsonl';
  const index = file('coaches/duel/tools/duel_profile/index.cjs');
  const invoke = (command, more) => {
    const env = {...process.env};
    delete env.NODE_OPTIONS;
    const result = spawnSync(process.execPath, [index, command, '--maps=' + mapFile,
      '--profile=' + file('coaches/duel/profile.json'), ...more], {stdio: 'inherit', env, windowsHide: true});
    if (result.error) throw result.error;
    return result.status;
  };
  if (play && !fs.existsSync(faults)) {
    const code = invoke('run', ['--mode=' + roster.rules, '--bot-a=' + bot, '--bot-b=' + coachPath,
      '--rng-key=' + keyFile, '--out=' + out, '--workers=1', '--timeout-ms=60000']);
    if (code !== 0 && !fs.existsSync(faults)) throw Error('裁判进程未正常完成');
  }
  const m = read(out + '.manifest.json');
  assert.deepEqual(m.bot_sha256, [plan.bot_sha256, coach.sha256]);
  const execution = Object.fromEntries(['tools/bulk_backend.cjs', 'tools/duel_profile/index.cjs',
    'tools/duel_profile/worker.cjs', 'tools/duel_profile/profile.cjs'].map(name => [name, roster.runtime['coaches/duel/' + name]]));
  assert.deepEqual(m.execution, execution);
  assert.deepEqual({mode: m.mode, maps: m.maps_sha256, key: m.rng_key_sha256, games: m.games, cap: m.max_turns,
    timeout: m.timeout_ms, profile: m.profile_sha256, node: m.node, backend: m.backend},
    {mode: plan.rules, maps: plan.maps_sha256, key: plan.rng_key_sha256, games: 2, cap: 1800, timeout: 60000,
      profile: roster.runtime['coaches/duel/profile.json'], node: roster.node, backend: 'js'});
  const rows = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  if (action === 'replay') {
    assert.ok(['0', '1'].includes(values.id) && values.viewer, 'replay 需要 --id=0|1 和 --viewer=新路径.json');
    const code = invoke('replay', ['--results=' + out, '--ids=' + values.id, '--viewer=' + path.resolve(values.viewer),
      '--frame-stride=2']);
    if (code) throw Error('该局无法导出回放');
    return;
  }
  if (rows.length && invoke('replay', ['--results=' + out])) throw Error('动作与终态复核失败');
  const failed = fs.existsSync(faults);
  console.log(JSON.stringify({opponent: coach, source: plan.bot_sha256, seed,
    completed: rows.map(row => ({id: row.id, seat: row.side, turns: row.turns,
      outcome: row.winner < 0 ? 'draw' : row.winner === row.side ? 'win' : 'loss', terminal: row.terminal_sha256})),
    complete: rows.length === 2 && !failed, faults: failed ? faults : null}));
  if (rows.length !== 2 || failed) process.exitCode = 2;
}
try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
