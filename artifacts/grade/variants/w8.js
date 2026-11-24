'use strict';
// revision 8: policy kind 8, garrison 1, half 0
function reset() {}
function act(view) {
  const h = view.armies.length, w = view.armies[0].length;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (!view.owned_cells[r][c] || view.armies[r][c] <= 1) continue;
    if (view.generals[r][c] && view.armies[r][c] < 1) continue;
    if (view.armies[r][c] < 2) continue;
    for (const [dr, dc, d] of [[0,-1,2],[-1,0,0],[1,0,1],[0,1,3]]) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      if (view.mountains[nr][nc] || view.structures_in_fog[nr][nc]) continue;
      if (view.owned_cells[nr][nc]) continue;
      if (!view.neutral_cells[nr][nc]) continue;
      if (view.armies[r][c] - 1 <= view.armies[nr][nc]) continue;
      return [0, r, c, d, 0];
    }
  }
  return [1, 0, 0, 0, 0];
}
module.exports = {act, reset};