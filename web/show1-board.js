// Show1 tabletop miniature board renderer for cricket-arena Generals viewers
// (/watch/, /ffa/, /ladder/, /generals/*).
//
// Contract (window.CricketBoard):
//   { drawFrame, describeCell, isVisible, isCut, palette,
//     TEAM_NAMES, TERRAIN_NAMES, GLYPHS }
//
// Frame shape:
//   { width, height, frames: [{ turn, cells: [{ terrain, owner, army,
//     supplied, visible }], note }] }
(function () {
  'use strict';

  const TERRAIN_NAMES = { plain: '平地', mountain: '山地', city: '城市', general: '主城' };
  const GLYPHS = { mountain: '▲', city: '▣', general: '♛' };
  const TEAM_NAMES = ['蓝方', '红方', '第三席', '第四席'];
  // Show1 refined seat palette: blue (seat 0), terracotta red (seat 1), ochre (seat 2), plum (seat 3).
  const SEAT_COLORS = ['#568999', '#b96950', '#b49a50', '#847b9d'];

  const LIGHT = {
    tileA: '#e6e6d2',
    tileB: '#eae9d7',
    fog: '#bfc8b3',
    fogLine: '#eef0de26',
    line: '#7c8e6312',
    cut: '#313f4966',
    select: '#344c3b',
  };

  const INK = {
    tileA: '#34483c',
    tileB: '#374c3f',
    fog: '#26392f',
    fogLine: '#93a58c0b',
    line: '#dbe2c507',
    cut: '#f0dca066',
    select: '#f0dca0',
  };

  const rgba = (hex, alpha) => {
    const v = hex.replace('#', '');
    return `rgba(${parseInt(v.slice(0, 2), 16)},${parseInt(v.slice(2, 4), 16)},${parseInt(v.slice(4, 6), 16)},${alpha})`;
  };

  function polygon(c, points, fill) {
    c.beginPath();
    points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  }

  function rect(c, x, y, w, h, color) {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  }

  function roundRect(c, x, y, w, h, r, color) {
    c.beginPath();
    if (c.roundRect) c.roundRect(x, y, w, h, r);
    else c.rect(x, y, w, h);
    c.fillStyle = color;
    c.fill();
  }

  function isInkTheme() {
    return document.documentElement.dataset.theme === 'ink';
  }

  function palette() {
    return isInkTheme() ? INK : LIGHT;
  }

  function isVisible(cell, view) {
    return view === -1 || Boolean(cell.visible && cell.visible[view]);
  }

  function isObstacle(cell, seen) {
    return !seen && (cell.terrain === 'city' || cell.terrain === 'mountain');
  }

  function isCut(cell, seen, view) {
    return seen && cell.owner >= 0 && (view === -1 || cell.owner === view) && cell.supplied === false;
  }

  // --- Show1 miniature art (ported from public/generals/web/render.js) ------

  function drawMountain(c, variant, ink) {
    c.fillStyle = ink ? '#101d1866' : '#35453620';
    c.beginPath();
    c.ellipse(0.55, 0.77, 0.39, 0.13, -0.15, 0, Math.PI * 2);
    c.fill();
    const shift = ((variant % 3) - 1) * 0.045;
    polygon(c, [[0.08, 0.76], [0.3, 0.34], [0.49, 0.76]], ink ? '#596c61' : '#a0ac96');
    polygon(c, [[0.3, 0.34], [0.37, 0.62], [0.49, 0.76], [0.28, 0.76]], ink ? '#33493f' : '#738a74');
    polygon(c, [[0.27, 0.78], [0.53 + shift, 0.12], [0.91, 0.78]], ink ? '#789080' : '#c0c7ac');
    polygon(c, [[0.53 + shift, 0.12], [0.6, 0.59], [0.91, 0.78], [0.55, 0.78]], ink ? '#3d5849' : '#859780');
    polygon(c, [[0.53 + shift, 0.12], [0.63, 0.32], [0.55, 0.29], [0.47, 0.34]], ink ? '#a6b7a2' : '#ece9d7');
    polygon(c, [[0.11, 0.78], [0.27, 0.64], [0.36, 0.81]], ink ? '#4b6456' : '#a3b096');
    rect(c, 0.71, 0.81, 0.11, 0.026, ink ? '#72806c' : '#c4cbb4');
  }

  function drawTower(c, x, y, color, ink) {
    rect(c, x + 0.025, y + 0.04, 0.21, 0.27, ink ? '#485b4c' : '#aaae91');
    rect(c, x, y, 0.15, 0.27, ink ? '#a7b59b' : '#e5dfbd');
    rect(c, x + 0.15, y, 0.075, 0.27, ink ? '#6b8069' : '#b7b99c');
    polygon(c, [[x - 0.035, y + 0.015], [x + 0.11, y - 0.13], [x + 0.255, y + 0.015]], color);
    polygon(c, [[x + 0.11, y - 0.13], [x + 0.255, y + 0.015], [x + 0.12, y + 0.015]], ink ? '#5f5142' : '#866f50');
    rect(c, x + 0.055, y + 0.11, 0.036, 0.065, ink ? '#314539' : '#5b6c58');
  }

  function drawFortress(c, color, ink, isGeneral) {
    const roof = isGeneral ? color : ink ? '#b7a27d' : '#a7966c';
    c.fillStyle = ink ? '#07191177' : '#4b51342a';
    c.beginPath();
    c.ellipse(0.53, 0.71, 0.41, 0.14, 0.05, 0, Math.PI * 2);
    c.fill();
    polygon(c, [[0.12, 0.37], [0.72, 0.37], [0.89, 0.55], [0.89, 0.72], [0.27, 0.72], [0.12, 0.59]], ink ? '#536b54' : '#b4b99b');
    rect(c, 0.19, 0.41, 0.58, 0.26, ink ? '#92a58b' : '#d9d6b4');
    rect(c, 0.25, 0.51, 0.46, 0.15, ink ? '#788f72' : '#c4c5a5');
    for (let i = 0; i < 4; i++) rect(c, 0.27 + i * 0.11, 0.47, 0.065, 0.07, ink ? '#c0c9b1' : '#f0ead2');
    if (isGeneral) {
      rect(c, 0.36, 0.24, 0.3, 0.31, ink ? '#d0d2b7' : '#ece4c5');
      rect(c, 0.58, 0.24, 0.08, 0.31, ink ? '#8c9d81' : '#c5c5a2');
      polygon(c, [[0.3, 0.27], [0.49, 0.11], [0.72, 0.27]], roof);
      rect(c, 0.46, 0.37, 0.075, 0.13, ink ? '#374b3a' : '#64725a');
      rect(c, 0.48, 0.025, 0.022, 0.2, ink ? '#d7dfc8' : '#53614e');
      polygon(c, [[0.5, 0.027], [0.77, 0.077], [0.5, 0.13]], color);
      rect(c, 0.5, 0.027, 0.02, 0.104, ink ? '#f1e3b5' : '#fff1c6');
    }
    drawTower(c, 0.12, 0.35, roof, ink);
    drawTower(c, 0.66, 0.35, roof, ink);
    roundRect(c, 0.43, 0.49, 0.13, 0.18, 0.065, ink ? '#3b4e3d' : '#78836a');
    rect(c, 0.37, 0.68, 0.26, 0.035, ink ? '#b1bda1' : '#e0dcc2');
  }

  function drawUnknownStructure(c, ink) {
    polygon(c, [[0.34, 0.46], [0.5, 0.36], [0.66, 0.46], [0.5, 0.57]], ink ? '#71836b' : '#8f9e83');
    polygon(c, [[0.34, 0.46], [0.5, 0.57], [0.5, 0.67], [0.34, 0.56]], ink ? '#4a6050' : '#a1af93');
    polygon(c, [[0.5, 0.57], [0.66, 0.46], [0.66, 0.56], [0.5, 0.67]], ink ? '#3e5445' : '#7d9175');
  }

  function drawArmyBadge(c, army, cell, owner, color, building, ink) {
    const text = army > 999 ? `${Math.round(army / 100) / 10}k` : String(army);
    const font = Math.max(9.5, Math.min(20, cell * (building ? 0.36 : 0.43)));
    c.font = `700 ${font}px 'Segoe UI', Arial, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const x = cell / 2;
    const y = cell * (building ? 0.77 : 0.52);
    if (building) {
      const width = Math.min(cell * 0.92, Math.max(font + 6, c.measureText(text).width + 7));
      const height = font + 3.5;
      roundRect(c, x - width / 2, y - height / 2, width, height, Math.min(3, cell * 0.08), ink ? '#172b24e8' : '#f8f5e7ee');
      c.strokeStyle = owner >= 0 ? rgba(color, 0.65) : ink ? '#8e9d7744' : '#8d917144';
      c.lineWidth = 0.75;
      c.stroke();
    }
    c.fillStyle = building ? (ink ? '#f3eed7' : '#354b3e') : (ink ? '#f6f0df' : '#263f34');
    c.fillText(text, x, y + 0.5, cell * 0.88);
  }

  function drawCutHatch(c, cw, ch, pal) {
    c.save();
    c.beginPath();
    c.rect(0, 0, cw, ch);
    c.clip();
    c.strokeStyle = pal.cut;
    c.lineWidth = 1.6;
    for (let t = -ch; t < cw; t += 7) {
      c.beginPath();
      c.moveTo(t, ch);
      c.lineTo(t + ch, 0);
      c.stroke();
    }
    c.restore();
  }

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
      previous = null,
      flash = 0,
    } = opts;
    const ink = isInkTheme();
    const pal = palette();
    const cellPx = Math.min(cellW, cellH);

    c.clearRect(0, 0, width, height);

    let detail = null;
    const land = [0, 0, 0, 0];
    const cells = frame.cells;
    const prevCells = previous && previous.cells && previous.cells.length === cells.length ? previous.cells : null;

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const r = Math.floor(i / cols);
      const col = i % cols;
      const x = col * cellW;
      const y = r * cellH;
      const seen = isVisible(cell, view);
      const obstacle = isObstacle(cell, seen);
      const cut = isCut(cell, seen, view);
      const owner = cell.owner;

      c.save();
      c.translate(x, y);

      // Checkerboard warm paper/ink terrain ground
      rect(c, 0, 0, cellW + 0.4, cellH + 0.4, (r + col) % 2 ? pal.tileA : pal.tileB);

      if (!seen) {
        rect(c, 0, 0, cellW + 0.4, cellH + 0.4, pal.fog);
        c.strokeStyle = pal.fogLine;
        c.lineWidth = 0.7;
        c.strokeRect(0.4, 0.4, cellW - 0.8, cellH - 0.8);
        if (obstacle) {
          c.save();
          c.scale(cellW, cellH);
          drawUnknownStructure(c, ink);
          c.restore();
        }
        c.restore();
        continue;
      }

      if (owner >= 0 && owner < 4) {
        land[owner]++;
        const color = SEAT_COLORS[owner];
        rect(c, 0, 0, cellW + 0.4, cellH + 0.4, rgba(color, ink ? 0.52 : 0.34));

        // Continuous territory outer borders (only draw border where neighbor has different owner)
        c.strokeStyle = rgba(color, 0.78);
        c.lineWidth = Math.max(1, cellPx * 0.036);
        c.beginPath();
        const sameOwner = (nr, nc) => {
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return false;
          const nb = cells[nr * cols + nc];
          return isVisible(nb, view) && nb.owner === owner;
        };
        if (!sameOwner(r - 1, col)) { c.moveTo(0, 0.6); c.lineTo(cellW, 0.6); }
        if (!sameOwner(r, col - 1)) { c.moveTo(0.6, 0); c.lineTo(0.6, cellH); }
        if (!sameOwner(r + 1, col)) { c.moveTo(0, cellH - 0.6); c.lineTo(cellW, cellH - 0.6); }
        if (!sameOwner(r, col + 1)) { c.moveTo(cellW - 0.6, 0); c.lineTo(cellW - 0.6, cellH); }
        c.stroke();
      }

      // Subtle parchment cell hairline
      c.strokeStyle = pal.line;
      c.lineWidth = 0.65;
      c.strokeRect(0.35, 0.35, cellW - 0.7, cellH - 0.7);

      // Subtle grass blades on neutral open plains
      if (cell.terrain === 'plain' && owner < 0 && cellPx > 24 && (i * 7 + 3) % 5 === 0) {
        c.strokeStyle = ink ? '#8d9b7329' : '#7f96652e';
        c.lineWidth = 0.75;
        c.beginPath();
        c.moveTo(cellW * 0.27, cellH * 0.72);
        c.lineTo(cellW * 0.24, cellH * 0.64);
        c.moveTo(cellW * 0.27, cellH * 0.72);
        c.lineTo(cellW * 0.31, cellH * 0.63);
        c.stroke();
      }

      // Golden capture flash on territory change
      if (flash > 0 && prevCells && prevCells[i].owner !== owner) {
        rect(c, 0, 0, cellW, cellH, `rgba(255,235,172,${(flash * 0.48).toFixed(3)})`);
      }

      // Supply-cut hatching (断粮 mode)
      if (cut) drawCutHatch(c, cellW, cellH, pal);

      // Miniature 3D terrain structures
      if (cell.terrain === 'mountain') {
        c.save();
        c.scale(cellW, cellH);
        drawMountain(c, i, ink);
        c.restore();
      } else if (cell.terrain === 'city' || cell.terrain === 'general') {
        const seatColor = owner >= 0 ? SEAT_COLORS[owner] : (ink ? '#bfaa7a' : '#b39d72');
        c.save();
        c.scale(cellW, cellH);
        drawFortress(c, seatColor, ink, cell.terrain === 'general');
        c.restore();
      }

      // Army count badge
      const isBuilding = cell.terrain === 'city' || cell.terrain === 'general';
      if (cell.terrain !== 'mountain' && (cell.army > 0 || owner >= 0)) {
        drawArmyBadge(c, cell.army, cellPx, owner, owner >= 0 ? SEAT_COLORS[owner] : '#8d9171', isBuilding, ink);
      }

      c.restore();

      if (i === selected) {
        c.strokeStyle = pal.select;
        c.lineWidth = 2;
        c.strokeRect(x + 2, y + 2, cellW - 4, cellH - 4);
        c.fillStyle = pal.select;
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          c.fillRect(x + dx * (cellW - 5), y + dy * (cellH - 5), 5, 5);
        }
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
    const parts = [pos, TERRAIN_NAMES[cell.terrain] || cell.terrain];
    if (cell.owner >= 0) parts.push((TEAM_NAMES[cell.owner] || '席 ' + cell.owner) + ' ' + cell.army + ' 兵');
    else if (cell.terrain === 'city') parts.push('中立驻军 ' + cell.army);
    if (cut) parts.push('断供（不产兵）');
    else if (cell.owner >= 0 && cell.supplied === true && (view === -1 || cell.owner === view)) {
      parts.push('补给连通');
    }
    return parts.join(' ｜ ');
  }

  window.CricketBoard = {
    drawFrame,
    describeCell,
    isVisible,
    isCut,
    palette,
    TEAM_NAMES,
    TERRAIN_NAMES,
    GLYPHS,
  };
})();
