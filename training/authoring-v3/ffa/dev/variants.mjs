// Acceptance-only bot generator. Each revision is a genuinely different policy
// so the action streams really differ and the iteration-depth gate counts them.
// They all stay within noise of each other because none of them fixes the core
// flaw: the bot never concentrates force on an enemy general, so land is never
// converted into an elimination.
export function variant(index) {
  const k = index % 10;
  const garrison = [1, 20, 1, 1, 1, 26, 1, 12, 1, 30][k];
  const minStack = [2, 2, 8, 2, 2, 2, 5, 2, 2, 2][k];
  const half = [0, 0, 0, 1, 0, 0, 1, 0, 0, 0][k];
  const order = [
    [[-1, 0, 0], [1, 0, 1], [0, -1, 2], [0, 1, 3]],
    [[-1, 0, 0], [1, 0, 1], [0, -1, 2], [0, 1, 3]],
    [[0, 1, 3], [0, -1, 2], [1, 0, 1], [-1, 0, 0]],
    [[1, 0, 1], [-1, 0, 0], [0, 1, 3], [0, -1, 2]],
    [[0, -1, 2], [0, 1, 3], [-1, 0, 0], [1, 0, 1]],
    [[-1, 0, 0], [1, 0, 1], [0, -1, 2], [0, 1, 3]],
    [[0, 1, 3], [1, 0, 1], [0, -1, 2], [-1, 0, 0]],
    [[1, 0, 1], [0, -1, 2], [0, 1, 3], [-1, 0, 0]],
    [[0, -1, 2], [-1, 0, 0], [1, 0, 1], [0, 1, 3]],
    [[0, 1, 3], [0, -1, 2], [-1, 0, 0], [1, 0, 1]],
  ][k];
  const onlyNeutral = k === 4 || k === 8;
  const boardReverse = k === 6 || k === 9;
  const rows = boardReverse
    ? 'for (let r = h - 1; r >= 0; r--) for (let c = 0; c < w; c++) {'
    : 'for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {';
  const dirs = JSON.stringify(order).replace(/","/g, '],[').replace(/[\[\]]/g, m => m);
  return [
    "'use strict';",
    '// revision ' + index + ': policy kind ' + k + ', garrison ' + garrison + ', half ' + half,
    'function reset() {}',
    'function act(view) {',
    '  const h = view.armies.length, w = view.armies[0].length;',
    '  ' + rows,
    '    if (!view.owned_cells[r][c] || view.armies[r][c] <= 1) continue;',
    '    if (view.generals[r][c] && view.armies[r][c] < ' + garrison + ') continue;',
    '    if (view.armies[r][c] < ' + minStack + ') continue;',
    '    for (const [dr, dc, d] of ' + dirs + ') {',
    '      const nr = r + dr, nc = c + dc;',
    '      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;',
    '      if (view.mountains[nr][nc] || view.structures_in_fog[nr][nc]) continue;',
    '      if (view.owned_cells[nr][nc]) continue;',
    onlyNeutral ? '      if (!view.neutral_cells[nr][nc]) continue;' : '',
    '      if (view.armies[r][c] - 1 <= view.armies[nr][nc]) continue;',
    '      return [0, r, c, d, ' + half + '];',
    '    }',
    '  }',
    '  return [1, 0, 0, 0, 0];',
    '}',
    'module.exports = {act, reset};',
    '',
  ].filter(line => line !== '').join('\n');
}
