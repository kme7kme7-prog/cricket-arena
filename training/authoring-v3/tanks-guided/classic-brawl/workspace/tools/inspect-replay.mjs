import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as D from '../engine/driver.mjs';

function parseArgs(argv) {
  const args = {seat: 0, turn: 0, every: 60, timeline: false, kills: false, json: false, 'show-input': false};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const raw = argv[i].slice(2);
    if (raw.includes('=')) {
      const at = raw.indexOf('=');
      args[raw.slice(0, at)] = raw.slice(at + 1);
      continue;
    }
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[raw] = argv[++i];
    else args[raw] = true;
  }
  if (!args.replay) throw new Error('用法: node tools/inspect-replay.mjs --replay <path> [--turn N] [--seat S] [--timeline] [--kills] [--every N] [--show-input] [--json]');
  args.seat = Number(args.seat);
  args.turn = Number(args.turn);
  args.every = Number(args.every);
  args.timeline = !!args.timeline;
  args.kills = !!args.kills;
  args.showInput = !!(args['show-input'] || args.showInput);
  args.json = !!args.json;
  return args;
}

function loadReplay(file) {
  const abs = path.resolve(file);
  const buf = fs.readFileSync(abs);
  const raw = abs.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return JSON.parse(raw);
}

try {
  const args = parseArgs(process.argv.slice(2));
  const replay = loadReplay(args.replay);
  const fp = D.fingerprint(replay, args.seat);
  if (args.kills && typeof D.killSummary === 'function') {
    const ks = D.killSummary(replay, args.seat);
    if (args.json) console.log(JSON.stringify({meta: replay.meta, seat: args.seat, fingerprint: fp, ...ks}, null, 2));
    else {
      console.log('== 击杀与死因归因 == ' + ks.seats.join(' / ') + '（关注席 ' + args.seat + ': ' + ks.seatId + '）');
      console.log('席 ' + args.seat + ' 指纹: ' + JSON.stringify(fp));
      for (const r of ks.rounds) {
        console.log('  [R' + r.round + '] t=' + r.tick + ' winner=' + r.winnerId + ' (' + r.reason + ') scores=' + JSON.stringify(r.scores));
        for (const k of ks.kills.filter(x => x.round === r.round)) {
          const mark = k.victim === args.seat ? (k.self ? ' [SELF!]' : ' [DIED!]') : k.killer === args.seat ? ' [KILL+]' : '';
          console.log('    t=' + String(k.tick).padStart(5) + '  ' + k.killerId + ' -> ' + k.victimId + '  (' + k.weapon + (k.bounces > 0 ? ', ' + k.bounces + '跳' : ', 直射') + ') @(' + k.x + ',' + k.y + ')' + mark);
        }
      }
    }
  } else if (args.timeline) {
    const rows = D.timeline(replay, args.every);
    if (args.json) console.log(JSON.stringify({meta: replay.meta, seat: args.seat, fingerprint: fp, timeline: rows}, null, 2));
    else {
      console.log('== 回放时间线 == ' + (replay.meta?.seats || []).join(' / ') + ' (' + (replay.meta?.reason || '') + ')');
      console.log('席 ' + args.seat + ' 指纹: ' + JSON.stringify(fp));
      for (const row of rows) console.log('  t=' + String(row.t).padStart(4) + '  ' + JSON.stringify(row));
    }
  } else {
    const view = D.viewFrame(replay, args.turn, args.seat);
    const input = args.showInput && typeof D.inspectInput === 'function' ? D.inspectInput(replay, args.turn, args.seat) : null;
    if (args.json) console.log(JSON.stringify({meta: replay.meta, seat: args.seat, turn: args.turn, fingerprint: fp, view, ...(input ? {input} : {})}, null, 2));
    else {
      console.log('== ' + view.title + ' ==');
      console.log(view.summary);
      console.log(view.ascii);
      console.log('席 ' + args.seat + ' 指纹: ' + JSON.stringify(fp));
      if (input) {
        console.log('== 席 ' + args.seat + ' @' + args.turn + ' 实收状态（--show-input）==');
        console.log(JSON.stringify(input, null, 2));
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
