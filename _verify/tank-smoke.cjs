'use strict';
// 直接跑一局四人坦克，不经过 HTTP。
// 用法：node _verify/tank-smoke.cjs [mapId] [seed]
// 输出：耗时、拍数、四席名次、faults。日志同时写到 _verify/logs/。

const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');

const tanks = require('../games/tanks/match.cjs');

const mapId = process.argv[2] || 'crossroads';
const seed = Number(process.argv[3] || 2);

const roster = tanks.loadTankRoster();
console.log('roster: ' + roster.length + ' 份坦克 bot');

// 挑四份差异明显的：快的、慢的、v8 重型搜索的
const want = ['harrier', 'tank26', 'vector', 'viper-longcat'];
const seats = want.map((id) => {
  const b = roster.find((x) => x.id === id);
  if (!b) throw new Error('名单里没有 ' + id);
  return {id: b.id, name: b.name, code: b.code};
});

(async () => {
  const t0 = performance.now();
  const match = await tanks.playBrawl({seats, seed, mapId});
  const wall = Math.round(performance.now() - t0);

  const lines = [];
  const say = (s) => {
    lines.push(s);
    console.log(s);
  };
  say('');
  say('地图 ' + mapId + ' · 种子 ' + seed);
  say('引擎耗时（playBrawl 内部计时）: ' + match.elapsedMs + ' ms');
  say('墙钟耗时（含加载与 require）    : ' + wall + ' ms');
  say('拍数: ' + match.ticks + ' / ' + match.maxTicks + ' · ms/拍: ' + match.msPerTick);
  say('结束原因: ' + match.stopReason);
  say('结果: ' + match.result);
  say('faults: ' + JSON.stringify(match.faults));
  say('抽样: ' + match.sampled + ' stride=' + match.stride + ' · frames=' + match.frames.length);
  say('');
  for (const s of [...match.seats].sort((a, b) => a.rank - b.rank)) {
    say('  #' + s.rank + '  ' + s.side + '  ' + s.name.padEnd(22)
      + ' 分 ' + String(s.points).padStart(3)
      + ' 杀 ' + String(s.kills).padStart(2)
      + ' 死 ' + String(s.deaths).padStart(2)
      + ' 命 ' + String(s.lives).padStart(2)
      + ' ' + s.status
      + (s.faults ? '  faults=' + s.faults + ' (' + s.lastError + ')' : ''));
  }
  say('');
  say('事件条数: ' + match.events.length);

  fs.mkdirSync(path.join(__dirname, 'logs'), {recursive: true});
  fs.writeFileSync(
    path.join(__dirname, 'logs', 'tank-smoke.log'),
    lines.join('\n') + '\n',
    'utf8',
  );
})();
