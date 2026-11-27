// duel-defender：依托基地雷达反击入侵者，平时在基地附近巡逻。中位线档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
function laneSteel(map,me,tx,ty){
  if(Math.abs(tx-me.x)<=1){
    const y0=Math.min(me.y,ty)+2,y1=Math.max(me.y,ty);
    for(let y=y0;y<y1;y++)for(let x=me.x;x<=me.x+1;x++)if(map[y]&&map[y][x]===2)return true;
  }else if(Math.abs(ty-me.y)<=1){
    const x0=Math.min(me.x,tx)+2,x1=Math.max(me.x,tx);
    for(let x=x0;x<x1;x++)for(let y=me.y;y<=me.y+1;y++)if(map[y]&&map[y][x]===2)return true;
  }else return true;
  return false;
}
function decide(state) {
  if (!mem || state.tick < mem.tick) mem = {tick:-1, corner:0};
  mem.tick = state.tick;
  const me = state.self, base = state.base;
  // 来犯子弹：侧移让开。
  for (const b of (state.baseRadar ? state.baseRadar.bullets : []).concat(state.radar.bullets)) {
    const ahead = b.dir === 0 && b.y > me.y && b.y - me.y < 8 && Math.abs(b.x - me.x) <= 2 ||
      b.dir === 2 && b.y < me.y && me.y - b.y < 8 && Math.abs(b.x - me.x) <= 2 ||
      b.dir === 3 && b.x > me.x && b.x - me.x < 8 && Math.abs(b.y - me.y) <= 2 ||
      b.dir === 1 && b.x < me.x && me.x - b.x < 8 && Math.abs(b.y - me.y) <= 2;
    if (ahead) {
      const dodge = (b.dir === 0 || b.dir === 2) ? 'right' : 'down';
      const alt = (b.dir === 0 || b.dir === 2) ? 'left' : 'up';
      if (free(state.map, me.x + DD[DIRS.indexOf(dodge)][0], me.y + DD[DIRS.indexOf(dodge)][1]))
        return {move: dodge, fire: false, intent: 'retreat'};
      if (free(state.map, me.x + DD[DIRS.indexOf(alt)][0], me.y + DD[DIRS.indexOf(alt)][1]))
        return {move: alt, fire: false, intent: 'retreat'};
    }
  }
  const foe = (state.baseRadar && state.baseRadar.tanks[0]) || state.radar.tanks[0];
  if (foe) {
    const dx = foe.x - me.x, dy = foe.y - me.y;
    if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1)
      return {move: Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'defend'};
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    if (free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]))
      return {move, fire: false, intent: 'defend'};
  }
  // 基地四个角落轮流蹲点。
  const corners = base.y < 13
    ? [[base.x - 4, base.y + 5], [base.x + 4, base.y + 5], [base.x - 4, base.y + 10], [base.x + 4, base.y + 10]]
    : [[base.x - 4, base.y - 7], [base.x + 4, base.y - 7], [base.x - 4, base.y - 12], [base.x + 4, base.y - 12]];
  if ((state.tick & 511) === 0) mem.corner = (mem.corner + 1) & 3;
  const [tx, ty] = corners[mem.corner];
  const dx = tx - me.x, dy = ty - me.y;
  const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy !== 0 ? (dy > 0 ? 'down' : 'up') : 'stay');
  return {move: move !== 'stay' && free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
    fire: false, intent: 'defend'};
}
