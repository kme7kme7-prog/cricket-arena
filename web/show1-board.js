// Board rendering for the cricket-arena viewer.
//
// Responsibility split:
//   show1-board.js  draws one frame onto a canvas (terrain, armies, fog,
//                   supply-cut hatching, selection).
//   app.js          owns state: which match, which frame, which tile.
//   watch-events.js builds the event log from frame deltas.
//
// The frame shape is the one /api/match and /api/demo return, and the one the
// recovered app.js validates:
//
//   { width, height, frames: [{ turn, cells: [ { terrain, owner, army,
//     supplied, visible } ], note }] }
//
//   terrain : 'plain' | 'mountain' | 'city' | 'general'
//   owner   : -1 neutral, 0 blue, 1 red
//   visible : [bool, bool], per seat
//
// Colours are the paper/ink palette from web/classic/web/style.css so the
// board sits inside the same visual system as the rest of the page. The class
// names .legend-mark.mountain / .castle / .command and .cut-mark in that
// stylesheet are the same vocabulary in miniature form.
//
// This file is authored, not recovered: no complete recorded body for
// show1-board.js survived the wipe. It is written against the frame contract
// above and the drawing vocabulary of web/classic/web/render.js.
(function () {
  'use strict';

  const TERRAIN_NAMES = { plain: '平地', mountain: '山地', city: '城市', general: '主城' };
  const GLYPHS = { mountain: '▲', city: '▣', general: '♛' };
  // Seats 0 and 1 keep the duel names. Seats 2 and 3 exist only in the
  // four-seat mode; without them describeCell() calls their land "中立".
  const TEAM_NAMES = ['蓝方', '红方', '第三席', '第四席'];

  const LIGHT = {
    tileA: '#e6e6d2',
    tileB: '#eae9d7',
    fog: '#4b5958',
    fogLine: '#66716c',
    line: '#87948b',
    blue: '#a5cee5',
    red: '#f0b1a0',
    seat2: '#dccfa4',
    seat3: '#c8c1d9',
    mountain: '#c4cfc2',
    neutral: '#f7f4e7',
    inkBlue: '#143f60',
    inkRed: '#672e20',
    inkSeat2: '#5c4f1d',
    inkSeat3: '#453b60',
    inkNeutral: '#526456',
    cut: '#313f4963',
    select: '#182723',
    obstacle: '#aeb7af',
    ridge: ['#889984', '#5c7566', '#445f54'],
    ridgeSnow: '#d5dfcf',
  };

  const INK = {
    tileA: '#34483c',
    tileB: '#374c3f',
    fog: '#1b2622',
    fogLine: '#0f1714',
    line: '#3d5346',
    blue: '#2f5876',
    red: '#6d3f30',
    seat2: '#5a5330',
    seat3: '#4a4358',
    mountain: '#3f5348',
    neutral: '#3a4d41',
    inkBlue: '#cfe4f2',
    inkRed: '#f2d3c6',
    inkSeat2: '#ece1bd',
    inkSeat3: '#dcd4ee',
    inkNeutral: '#d8dfd2',
    cut: '#d9c9a463',
    select: '#f1efe5',
    obstacle: '#4d6156',
    ridge: ['#5d7364', '#455a4d', '#33463c'],
    ridgeSnow: '#a9b6a4',
  };

  function palette() {
    const theme = document.documentElement.dataset.theme;
    return theme === 'ink' ? INK : LIGHT;
  }

  function isVisible(cell, view) {
    return view === -1 || Boolean(cell.visible && cell.visible[view]);
  }

  // A tile the viewer cannot see, but which is known to be a structure.
  function isObstacle(cell, seen) {
    return !seen && (cell.terrain === 'city' || cell.terrain === 'mountain');
  }

  // A cut tile is only hatched for someone entitled to know about the cut:
  // the viewer-all map, or the owner looking at its own land.
  function isCut(cell, seen, view) {
    return seen && cell.owner >= 0 && (view === -1 || cell.owner === view) && cell.supplied === false;
  }

  // Four seats, four fills. Before this, owner 2 and 3 fell through to the
  // neutral colour, so in a four-seat match two of the four players were
  // drawn as empty land and the board was unreadable.
  const SEAT_FILL = ['blue', 'red', 'seat2', 'seat3'];
  const SEAT_INK = ['inkBlue', 'inkRed', 'inkSeat2', 'inkSeat3'];

  const seatFill = (owner, pal) => pal[SEAT_FILL[owner]] || null;
  const seatInk = (owner, pal) => pal[SEAT_INK[owner]] || pal.inkNeutral;

  function tileFill(cell, seen, pal) {
    if (!seen) return pal.fog;
    const owner = seatFill(cell.owner, pal);
    if (owner) return owner;
    if (cell.terrain === 'mountain') return pal.mountain;
    return pal.neutral;
  }

  function drawMountain(c, x, y, cw, ch, pal) {
    c.save();
    c.translate(x + cw * 0.16, y + ch * 0.27);
    c.scale(cw * 0.68, ch * 0.5);
    const shapes = [
      [[[0, 0.89], [0.3, 0.22], [0.58, 0.89]], pal.ridge[0]],
      [[[0.2, 0.92], [0.59, 0], [1, 0.92]], pal.ridge[1]],
      [[[0.59, 0], [0.69, 0.24], [0.59, 0.19], [0.51, 0.27]], pal.ridgeSnow],
      [[[0.59, 0.19], [0.59, 0.92], [1, 0.92], [0.69, 0.24]], pal.ridge[2]],
    ];
    for (const [points, color] of shapes) {
      c.fillStyle = color;
      c.beginPath();
      points.forEach(([px, py], k) => (k ? c.lineTo(px, py) : c.moveTo(px, py)));
      c.closePath();
      c.fill();
    }
    c.restore();
  }

  function drawCutHatch(c, x, y, cw, ch, pal) {
    c.save();
    c.beginPath();
    c.rect(x, y, cw, ch);
    c.clip();
    c.strokeStyle = pal.cut;
    c.lineWidth = 1.7;
    for (let t = -ch; t < cw; t += 7) {
      c.beginPath();
      c.moveTo(x + t, y + ch);
      c.lineTo(x + t + ch, y);
      c.stroke();
    }
    c.restore();
  }

  function drawObstacle(c, x, y, cw, ch, pal) {
    c.fillStyle = pal.obstacle;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = Math.max(8, Math.floor(ch * 0.4)) + 'px sans-serif';
    c.fillText('◆', x + cw / 2, y + ch / 2);
  }

  // Returns the readout string for the selected tile, or null.
  function drawFrame(c, frame, opts) {
    const {
      cols,
      rows,
      cellW,
      cellH,
      view = -1,
      selected = -1,
      width,
      height,
    } = opts;
    const pal = palette();

    c.clearRect(0, 0, width, height);

    let detail = null;
    const land = [0, 0, 0, 0];

    for (let i = 0; i < frame.cells.length; i++) {
      const cell = frame.cells[i];
      const r = Math.floor(i / cols);
      const col = i % cols;
      const x = col * cellW;
      const y = r * cellH;

      const seen = isVisible(cell, view);
      const obstacle = isObstacle(cell, seen);
      const cut = isCut(cell, seen, view);

      c.fillStyle = (r + col) % 2 ? pal.tileA : pal.tileB;
      c.fillRect(x, y, cellW, cellH);
      c.fillStyle = tileFill(cell, seen, pal);
      c.globalAlpha = seen ? 1 : 0.92;
      c.fillRect(x, y, cellW + 0.4, cellH + 0.4);
      c.globalAlpha = 1;

      c.strokeStyle = seen ? pal.line + '80' : pal.fogLine;
      c.lineWidth = 0.7;
      c.strokeRect(x, y, cellW, cellH);

      if (cut) drawCutHatch(c, x, y, cellW, cellH, pal);
      if (obstacle) drawObstacle(c, x, y, cellW, cellH, pal);

      if (seen) {
        if (cell.owner >= 0) land[cell.owner]++;

        const glyph = GLYPHS[cell.terrain];
        const showNumber = cell.owner >= 0 || cell.terrain === 'city';

        if (cell.terrain === 'mountain') {
          drawMountain(c, x, y, cellW, cellH, pal);
        } else if (glyph) {
          c.fillStyle = seatInk(cell.owner, pal);
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          const scale = showNumber ? 0.4 : 0.48;
          c.font = 'bold ' + Math.floor(Math.min(cellW, cellH) * scale) + 'px "Segoe UI Symbol",sans-serif';
          c.fillText(glyph, x + cellW / 2, y + cellH * (showNumber ? 0.27 : 0.5));
        }

        if (showNumber) {
          c.fillStyle = seatInk(cell.owner, pal);
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.font = 'bold ' + Math.max(8, Math.floor(Math.min(cellW, cellH) * 0.39)) + 'px Consolas,monospace';
          const ty = glyph ? 0.72 : 0.52;
          c.fillText(String(cell.army), x + cellW / 2, y + cellH * ty, cellW * 0.94);
        }
      }

      if (i === selected) {
        c.strokeStyle = pal.select;
        c.lineWidth = 2.6;
        c.strokeRect(x + 1.6, y + 1.6, cellW - 3.2, cellH - 3.2);
        detail = describeCell(cell, i, cols, seen, obstacle, cut, view);
      }
    }

    return { detail, land };
  }

  function describeCell(cell, i, cols, seen, obstacle, cut, view) {
    const pos = '坐标 (' + Math.floor(i / cols) + ', ' + (i % cols) + ')';
    if (!seen) {
      return pos + (obstacle ? ' ｜ 迷雾中的障碍（城市或山地）' : ' ｜ 迷雾覆盖');
    }
    const parts = [pos, (TEAM_NAMES[cell.owner] || '中立') + ' · ' + (TERRAIN_NAMES[cell.terrain] || '地块')];
    if (cell.terrain !== 'mountain') parts.push('兵力 ' + cell.army);
    if (cell.owner >= 0 && (view === -1 || cell.owner === view)) {
      parts.push(cut ? '补给中断' : '补给连通');
    }
    return parts.filter(Boolean).join(' ｜ ');
  }

  window.CricketBoard = {
    TERRAIN_NAMES,
    GLYPHS,
    TEAM_NAMES,
    palette,
    isVisible,
    isCut,
    drawFrame,
    describeCell,
  };
})();
