import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {decodeFrame} from '../../engine/engine/replay.js';

function replayFile(runDir, id) {
  const base = id.endsWith('.json.gz') ? id : id + '.json.gz';
  const candidates = [
    path.join(runDir, 'replays', base),
    path.join(runDir, base),
    path.join(runDir, id, 'replay.json'),
  ];
  if (fs.existsSync(runDir) && fs.statSync(runDir).isFile()) candidates.unshift(runDir);
  const file = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (!file) throw new Error('找不到回放：' + path.join(runDir, 'replays', base));
  return file;
}

function readReplay(file) {
  const bytes = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
  return JSON.parse(text);
}

function page(data) {
  const colors = ['#d86b3a', '#5d8fd6', '#5fae7a', '#b17bc4'];
  const cells = [];
  for (let i = 0; i < data.board.owners.length; i++) {
    const owner = data.board.owners[i];
    const mark = data.board.cities[i] ? 'C' : data.board.generals[i] ? 'G' : '';
    const fill = owner < 0 ? (owner === -2 ? '#666' : '#e8e3d8') : colors[owner];
    cells.push('<div class="cell" style="background:' + fill + '">' + data.board.armies[i] + mark + '</div>');
  }
  return '<!doctype html><meta charset="utf-8"><title>' + data.title + '</title>' +
    '<style>body{font:14px system-ui;margin:18px;max-width:900px}.board{display:grid;' +
    'grid-template-columns:repeat(' + data.meta.h + ',minmax(0,1fr));gap:1px;width:min(92vw,760px)}' +
    '.cell{aspect-ratio:1;display:grid;place-content:center;color:#fff;font-size:10px;text-align:center}</style>' +
    '<h1>' + data.title + '</h1><p>' + data.summary + '</p><div class="board">' + cells.join('') + '</div>';
}

export function exportView(runDir, id, turn) {
  const file = replayFile(path.resolve(runDir), id);
  const replay = readReplay(file);
  if (!Array.isArray(replay.frames) || !replay.frames.length) throw new Error('回放帧为空：' + file);
  const target = Math.max(0, Math.min(replay.frames.length - 1, Number.isFinite(turn) ? turn : 0));
  const meta = replay.meta || {};
  const decoded = decodeFrame(replay.frames[target], meta);
  const board = {
    t: decoded.t,
    owners: [...decoded.owners],
    armies: [...decoded.armies],
    generals: [...decoded.generals],
    cities: [...decoded.cities],
    eliminated: [...decoded.eliminated],
    events: decoded.events || [],
  };
  const names = (meta.entrants || []).map(item => item.name);
  const bots = names.length ? names : meta.bots || [];
  const title = bots.join(' / ') + ' - turn ' + target;
  const summary = (meta.reason || 'done') + '; final turn ' + meta.turns + '; ' + path.basename(file);
  return {schema: 'cricket-arena/ffa-view/1', title, summary,
    meta: {n: meta.n, h: meta.h, w: meta.w, turns: meta.turns, winner: meta.winner, bots},
    board: {...board}, html: page({title, summary, meta, board})};
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase().endsWith('view.mjs')) {
  try {
    const [runDir, id, turn] = process.argv.slice(2);
    if (!runDir || !id) throw new Error('用法: node tools/lib/view.mjs <batchDir|replay.json.gz> <id|replay.json.gz> [turn]');
    console.log(JSON.stringify(exportView(runDir, id, Number(turn ?? 0))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
