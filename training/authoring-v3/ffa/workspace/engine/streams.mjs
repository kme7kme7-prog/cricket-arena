import fs from 'node:fs';
import path from 'node:path';
/** Decode an indexed frame. */
export function decodeIndexed(frame) {
  const source = Buffer.from(frame.o, 'base64');
  if (source.length % 4) throw new Error('invalid owner bytes');
  const owners = new Int32Array(source.length / 4);
  for (let i = 0; i < owners.length; i++) owners[i] = source.readInt32LE(i * 4);
  const army = Buffer.from(frame.a, 'base64');
  if (army.length !== owners.length * 4) throw new Error('army length differs');
  const armies = new Uint32Array(owners.length);
  for (let i = 0; i < armies.length; i++) armies[i] = army.readUInt32LE(i * 4);
  return {t: frame.t, owners, armies, generals: [...frame.g].map(Boolean),
    cities: [...frame.c].map(Boolean), eliminated: frame.eliminated, events: frame.events};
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

/** Export one public frame for hand import and a standalone preview. */
export function exportView(runDir, id, turn) {
  const replay = JSON.parse(fs.readFileSync(path.join(runDir, id, 'replay.json'), 'utf8'));
  const target = Math.max(0, Math.min(replay.frames.length - 1, turn));
  const meta = replay.meta, board = decodeIndexed(replay.frames[target]);
  const title = meta.bots.join(' / ') + ' - turn ' + target;
  const summary = (meta.reason || 'done') + '; final turn ' + meta.turns;
  return {schema: 'cricket-arena/ffa-view/1', title, summary,
    meta: {n: meta.n, h: meta.h, w: meta.w, turns: meta.turns, winner: meta.winner, bots: meta.bots},
    board: {...board, owners: [...board.owners]}, html: page({title, summary, meta, board})};
}
